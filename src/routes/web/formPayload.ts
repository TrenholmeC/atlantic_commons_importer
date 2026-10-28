import type { ItemSchema } from '../../schema/schemaTypes';

/**
 * The shape of `req.body` once Express's `urlencoded({ extended: true })`
 * parser (which uses `qs`) has parsed a submission that used the form's
 * bracket-notation field names, e.g.:
 *
 *   labels[en]=Jane&descriptions[en]=...&properties[P33][]=Q1&properties[P33][]=Q2
 *
 * becomes:
 *
 *   { labels: { en: 'Jane' }, descriptions: { en: '...' },
 *     properties: { P33: ['Q1', 'Q2'] } }
 *
 * This is also the shape the client-side enhancement script
 * (`public/js/form-submit.js`) builds by hand before `fetch`-ing
 * `/api/items` directly, so this type/function is shared vocabulary
 * between the no-JS server path and (conceptually) the JS client path.
 */
export interface FormSubmission {
  labels?: Record<string, unknown>;
  descriptions?: Record<string, unknown>;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The JSON payload shape documented in DESIGN.md §8, "Request payload shape". */
export interface ItemPayload {
  schema: string;
  labels: Record<string, string>;
  descriptions: Record<string, string>;
  properties: Record<string, unknown[]>;
}

/**
 * Normalizes a raw form field value (which may be `undefined`, a single
 * string, or an array of strings depending on how many slots were filled
 * in) into a trimmed, non-empty-only array. Non-string values (e.g. an
 * inline-object a future `wikibase-item` picker might submit) pass through
 * untouched.
 */
function normalizeValues(raw: unknown): unknown[] {
  if (raw === undefined || raw === null) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr
    .filter((v) => !(typeof v === 'string' && v.trim().length === 0))
    .map((v) => (typeof v === 'string' ? v.trim() : v));
}

function normalizeLangMap(raw: unknown, languages: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === null || typeof raw !== 'object') return out;
  const map = raw as Record<string, unknown>;
  for (const lang of languages) {
    const value = map[lang];
    if (typeof value === 'string' && value.trim().length > 0) {
      out[lang] = value.trim();
    }
  }
  return out;
}

/**
 * Pure transformation: schema + parsed form submission -> the JSON payload
 * shape `POST /api/items` expects (DESIGN.md §8). Every property's value
 * is always an array, even when the schema caps it at a single value, and
 * empty/whitespace-only slots (left over from unfilled "add another value"
 * slots or the no-JS fallback's extra blank slot) are dropped.
 *
 * This function does not validate cardinality or datatype-specific shape
 * — that's the resolver/datatype-parser's job on the `/api/items` side.
 */
export function buildItemPayload(schema: ItemSchema, submission: FormSubmission): ItemPayload {
  const labels = normalizeLangMap(submission.labels, schema.labelLanguages);
  const descriptions = normalizeLangMap(submission.descriptions, schema.labelLanguages);

  const properties: Record<string, unknown[]> = {};
  const rawProperties = submission.properties ?? {};
  for (const prop of schema.properties) {
    properties[prop.pid] = normalizeValues((rawProperties as Record<string, unknown>)[prop.pid]);
  }

  return { schema: schema.id, labels, descriptions, properties };
}
