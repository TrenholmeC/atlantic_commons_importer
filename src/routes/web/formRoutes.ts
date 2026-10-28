import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Router, type Request } from 'express';
import 'express-session';
import { Eta } from 'eta';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import type { PropertySpec } from '../../schema/schemaTypes';
import { parserRegistry } from '../../datatypes/registry';
import type { DatatypeParser } from '../../datatypes/types';
import { buildItemPayload, type FormSubmission } from './formPayload';
import { isUiLang, translator, type UiLang } from '../../i18n/translations';

// Additive module augmentation: the form router stores a CSRF token and the
// chosen UI language in the existing express-session (sessions are already
// cookie-backed per DESIGN.md §7/§11), so it needs two extra fields on
// SessionData. This does not touch any other module's use of the session.
declare module 'express-session' {
  interface SessionData {
    csrfToken?: string;
    uiLang?: UiLang;
  }
}

/**
 * The UI language (English/Canadian French — DESIGN.md §9) is a `?lang=`
 * query param on any form route, persisted into the session so it sticks
 * across navigation without needing to be repeated on every link. Falls
 * back to English when neither is set.
 */
function resolveUiLang(req: Request): UiLang {
  const queryLang = req.query.lang;
  if (isUiLang(queryLang)) {
    req.session.uiLang = queryLang;
    return queryLang;
  }
  return req.session.uiLang ?? 'en';
}

const eta = new Eta({
  views: path.join(__dirname, '../../views'),
  cache: process.env.NODE_ENV === 'production',
});

export interface RenderedField extends PropertySpec {
  formInputType: DatatypeParser['formInputType'];
  /** Whether a real parser is registered for this field's datatype — distinct
   *  from formInputType, since a registered parser can itself declare 'text'
   *  (e.g. external-id). Drives the "no dedicated parser yet" hint below. */
  hasParser: boolean;
  repeatable: boolean;
  /** Number of empty slots to render for the no-JS fallback. */
  initialSlots: number;
}

function toRenderedField(prop: PropertySpec): RenderedField {
  const repeatable = prop.cardinality.max === null || prop.cardinality.max > 1;
  // Exactly enough slots to satisfy cardinality.min, with a floor of 1 so
  // there's always a box to type into — not padded up to 2 "in case you
  // want more", which just left optional, normally-single-valued fields
  // (e.g. a YouTube video id) looking like they needed two values.
  const cap = prop.cardinality.max === null ? Infinity : prop.cardinality.max;
  const initialSlots = repeatable ? Math.min(Math.max(1, prop.cardinality.min), cap) : 1;
  const parser = parserRegistry[prop.datatype];
  return {
    ...prop,
    // Fall back to a plain text input for any datatype that doesn't have a
    // registered parser yet — those parsers are separate, independently-
    // landing modules (see DESIGN.md §9).
    formInputType: parser?.formInputType ?? 'text',
    hasParser: parser !== undefined,
    repeatable,
    initialSlots,
  };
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
    const lang = resolveUiLang(req);
    const schemas = registry.list().map(({ id, label, description }) => ({ id, label, description }));
    res.type('html').send(eta.render('index', { schemas, lang, t: translator(lang), currentPath: req.path }));
  });

  router.get('/items/new/:schemaId', (req, res) => {
    const lang = resolveUiLang(req);
    const t = translator(lang);
    const schema = registry.get(req.params.schemaId);
    if (!schema) {
      res
        .status(404)
        .type('html')
        .send(
          eta.render('error', {
            message: t('unknownSchema', { id: req.params.schemaId }),
            lang,
            t,
            currentPath: req.path,
          }),
        );
      return;
    }

    const csrfToken = ensureCsrfToken(req.session);
    const fields = schema.properties.map(toRenderedField);

    res.type('html').send(eta.render('form', { schema, fields, csrfToken, lang, t, currentPath: req.path }));
  });

  router.post('/items/new/:schemaId', async (req, res) => {
    const lang = resolveUiLang(req);
    const t = translator(lang);
    const schema = registry.get(req.params.schemaId);
    if (!schema) {
      res
        .status(404)
        .type('html')
        .send(
          eta.render('error', {
            message: t('unknownSchema', { id: req.params.schemaId }),
            lang,
            t,
            currentPath: req.path,
          }),
        );
      return;
    }

    const submittedToken = typeof req.body?._csrf === 'string' ? req.body._csrf : undefined;
    if (!submittedToken || submittedToken !== req.session.csrfToken) {
      res
        .status(403)
        .type('html')
        .send(eta.render('error', { message: t('invalidCsrf'), lang, t, currentPath: req.path }));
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
          currentPath: req.path,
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
          currentPath: req.path,
        }),
      );
    }
  });

  return router;
}
