import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import 'express-session';
import { Eta } from 'eta';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import type { Cardinality, PropertySpec, QualifierSpec } from '../../schema/schemaTypes';
import { parserRegistry } from '../../datatypes/registry';
import type { DatatypeParser } from '../../datatypes/types';
import { buildItemPayload, type FormSubmission } from './formPayload';
import { ALL_STRINGS, translator, type UiLang } from '../../i18n/translations';

// Additive module augmentation: the form router stores a CSRF token in the
// existing express-session (sessions are already cookie-backed per
// DESIGN.md §7/§11). This does not touch any other module's use of the
// session. The UI language itself is no longer session state — see below.
declare module 'express-session' {
  interface SessionData {
    csrfToken?: string;
  }
}

/**
 * The UI language (English/Canadian French — DESIGN.md §9) lives in the
 * browser's localStorage, not server state: `public/js/lang-switch.js`
 * applies a stored preference (or, failing that, the browser's own
 * language) on every page load without a round trip. This function only
 * picks the *initial server-rendered guess* — for the first-ever request
 * (nothing in localStorage yet) and for clients with JS disabled — from
 * the `Accept-Language` request header, so the un-enhanced render is
 * already a reasonable match rather than always defaulting to English.
 */
function resolveAcceptLanguage(header: string | undefined): UiLang {
  if (!header) return 'en';
  const tags = header
    .split(',')
    .map((part) => part.split(';')[0]?.trim().toLowerCase())
    .filter((tag): tag is string => Boolean(tag));
  for (const tag of tags) {
    // fr-ca is the only French variant this project supports (DESIGN.md
    // §1/§4) — any French tag (fr, fr-FR, fr-CA, ...) maps to it.
    if (tag.startsWith('fr')) return 'fr-ca';
    if (tag.startsWith('en')) return 'en';
  }
  return 'en';
}

/** Static regardless of request — computed once, not per render. */
const I18N_JSON = JSON.stringify(ALL_STRINGS);

const eta = new Eta({
  views: path.join(__dirname, '../../views'),
  cache: process.env.NODE_ENV === 'production',
});

interface RenderedValueMeta {
  formInputType: DatatypeParser['formInputType'];
  /** Whether a real parser is registered for this field's datatype — distinct
   *  from formInputType, since a registered parser can itself declare 'text'
   *  (e.g. external-id). Drives the "no dedicated parser yet" hint below. */
  hasParser: boolean;
  repeatable: boolean;
  /** Number of empty slots to render for the no-JS fallback. */
  initialSlots: number;
}

export interface RenderedQualifierField extends QualifierSpec, RenderedValueMeta {}

export interface RenderedField extends PropertySpec, RenderedValueMeta {
  /**
   * Rendered qualifier sub-fields for this property (empty if it declares
   * none). Only rendered with their own `{ value, qualifiers }` wrapper
   * markup when the property itself is non-repeatable — see
   * docs/web-form.md for why a repeatable *and* qualified property isn't
   * supported by the form yet.
   */
  qualifierFields: RenderedQualifierField[];
}

function computeValueMeta(datatype: string, cardinality: Cardinality): RenderedValueMeta {
  const repeatable = cardinality.max === null || cardinality.max > 1;
  // Exactly enough slots to satisfy cardinality.min, with a floor of 1 so
  // there's always a box to type into — not padded up to 2 "in case you
  // want more", which just left optional, normally-single-valued fields
  // (e.g. a YouTube video id) looking like they needed two values.
  const cap = cardinality.max === null ? Infinity : cardinality.max;
  const initialSlots = repeatable ? Math.min(Math.max(1, cardinality.min), cap) : 1;
  const parser = parserRegistry[datatype];
  return {
    // Fall back to a plain text input for any datatype that doesn't have a
    // registered parser yet — those parsers are separate, independently-
    // landing modules (see DESIGN.md §9).
    formInputType: parser?.formInputType ?? 'text',
    hasParser: parser !== undefined,
    repeatable,
    initialSlots,
  };
}

function toRenderedField(prop: PropertySpec): RenderedField {
  const meta = computeValueMeta(prop.datatype, prop.cardinality);
  // Qualifier UI is only offered when the property itself is non-repeatable
  // (see RenderedField.qualifierFields doc comment); a repeatable qualified
  // property still renders, just without qualifier inputs, same as before.
  const qualifierFields: RenderedQualifierField[] =
    meta.repeatable || !prop.qualifiers
      ? []
      : prop.qualifiers.map((q) => ({ ...q, ...computeValueMeta(q.datatype, q.cardinality) }));
  return { ...prop, ...meta, qualifierFields };
}

function ensureCsrfToken(session: Express.Request['session']): string {
  if (!session.csrfToken) {
    session.csrfToken = randomBytes(24).toString('hex');
  }
  return session.csrfToken;
}

/**
 * Builds the schema-driven web form (DESIGN.md §9). Routes chosen (see
 * DESIGN.md §9/§10, kept in sync with this file):
 *
 *   GET  /                          list registered schemas
 *   GET  /items/new/:schemaId       render the create-item form
 *   POST /items/new/:schemaId       no-JS fallback: build the JSON payload
 *                                   server-side and forward it to this same
 *                                   app's own POST /api/items
 */
export function createFormRouter(registry: SchemaRegistry): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const lang = resolveAcceptLanguage(req.headers['accept-language']);
    const schemas = registry.list().map(({ id, label, description }) => ({ id, label, description }));
    res.type('html').send(eta.render('index', { schemas, lang, t: translator(lang), i18nJson: I18N_JSON }));
  });

  router.get('/items/new/:schemaId', (req, res) => {
    const lang = resolveAcceptLanguage(req.headers['accept-language']);
    const t = translator(lang);
    const schema = registry.get(req.params.schemaId);
    if (!schema) {
      res
        .status(404)
        .type('html')
        .send(
          eta.render('error', {
            messageKey: 'unknownSchema',
            messageVars: { id: req.params.schemaId },
            lang,
            t,
            i18nJson: I18N_JSON,
          }),
        );
      return;
    }

    const csrfToken = ensureCsrfToken(req.session);
    const fields = schema.properties.map(toRenderedField);

    res.type('html').send(eta.render('form', { schema, fields, csrfToken, lang, t, i18nJson: I18N_JSON }));
  });

  router.post('/items/new/:schemaId', async (req, res) => {
    const lang = resolveAcceptLanguage(req.headers['accept-language']);
    const t = translator(lang);
    const schema = registry.get(req.params.schemaId);
    if (!schema) {
      res
        .status(404)
        .type('html')
        .send(
          eta.render('error', {
            messageKey: 'unknownSchema',
            messageVars: { id: req.params.schemaId },
            lang,
            t,
            i18nJson: I18N_JSON,
          }),
        );
      return;
    }

    const submittedToken = typeof req.body?._csrf === 'string' ? req.body._csrf : undefined;
    if (!submittedToken || submittedToken !== req.session.csrfToken) {
      res
        .status(403)
        .type('html')
        .send(eta.render('error', { messageKey: 'invalidCsrf', messageVars: {}, lang, t, i18nJson: I18N_JSON }));
      return;
    }

    const payload = buildItemPayload(schema, req.body as FormSubmission);

    try {
      const target = new URL('/api/items', `${req.protocol}://${req.get('host')}`);
      const apiRes = await fetch(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          // Forward the session cookie so /api/items sees the same
          // authenticated session as this request, per DESIGN.md §11.
          Cookie: req.headers.cookie ?? '',
        },
        body: JSON.stringify(payload),
      });
      const text = await apiRes.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      res.status(apiRes.status).type('html').send(
        eta.render('result', {
          ok: apiRes.ok,
          status: apiRes.status,
          body: JSON.stringify(body, null, 2),
          payload: JSON.stringify(payload, null, 2),
          lang,
          t,
          i18nJson: I18N_JSON,
        }),
      );
    } catch (err) {
      res.status(502).type('html').send(
        eta.render('result', {
          ok: false,
          status: 502,
          body: err instanceof Error ? err.message : String(err),
          payload: JSON.stringify(payload, null, 2),
          lang,
          t,
          i18nJson: I18N_JSON,
        }),
      );
    }
  });

  return router;
}
