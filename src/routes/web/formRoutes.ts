import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import 'express-session';
import { Eta } from 'eta';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import type { PropertySpec } from '../../schema/schemaTypes';
import { parserRegistry } from '../../datatypes/registry';
import type { DatatypeParser } from '../../datatypes/types';
import { buildItemPayload, type FormSubmission } from './formPayload';

// Additive module augmentation: the form router stores a CSRF token in the
// existing express-session (sessions are already cookie-backed per
// DESIGN.md §7/§11), so it needs one extra field on SessionData. This does
// not touch any other module's use of the session.
declare module 'express-session' {
  interface SessionData {
    csrfToken?: string;
  }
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

  router.get('/', (_req, res) => {
    const schemas = registry.list().map(({ id, label, description }) => ({ id, label, description }));
    res.type('html').send(eta.render('index', { schemas }));
  });

  router.get('/items/new/:schemaId', (req, res) => {
    const schema = registry.get(req.params.schemaId);
    if (!schema) {
      res
        .status(404)
        .type('html')
        .send(eta.render('error', { message: `Unknown schema "${req.params.schemaId}".` }));
      return;
    }

    const csrfToken = ensureCsrfToken(req.session);
    const fields = schema.properties.map(toRenderedField);

    res.type('html').send(eta.render('form', { schema, fields, csrfToken }));
  });

  router.post('/items/new/:schemaId', async (req, res) => {
    const schema = registry.get(req.params.schemaId);
    if (!schema) {
      res
        .status(404)
        .type('html')
        .send(eta.render('error', { message: `Unknown schema "${req.params.schemaId}".` }));
      return;
    }

    const submittedToken = typeof req.body?._csrf === 'string' ? req.body._csrf : undefined;
    if (!submittedToken || submittedToken !== req.session.csrfToken) {
      res
        .status(403)
        .type('html')
        .send(eta.render('error', { message: 'Invalid or missing CSRF token. Please reload the form and try again.' }));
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
        }),
      );
    } catch (err) {
      res.status(502).type('html').send(
        eta.render('result', {
          ok: false,
          status: 502,
          body: err instanceof Error ? err.message : String(err),
          payload: JSON.stringify(payload, null, 2),
        }),
      );
    }
  });

  return router;
}
