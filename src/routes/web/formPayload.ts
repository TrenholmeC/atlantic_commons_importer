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
 * For a qualified property's value (`properties[P33][0][value]=Q1` +
 * `properties[P33][0][qualifiers][P45][]=Q2`), `qs` produces an array of
 * wrapper objects instead of an array of bare strings:
 *
 *   { properties: { P33: [{ value: 'Q1', qualifiers: { P45: ['Q2'] } }] } }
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

function isWrapperObject(value: unknown): value is { value?: unknown; qualifiers?: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'qualifiers' in value;
}

/** Trims strings, drops blank entries; non-strings (e.g. a future wikibase-item picker's `{id}`) pass through untouched. */
function normalizeValues(raw: unknown): unknown[] {
  if (raw === undefined || raw === null) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr
    .filter((v) => !(typeof v === 'string' && v.trim().length === 0))
    .map((v) => (typeof v === 'string' ? v.trim() : v));
}

/**
 * Normalizes a property's raw value array, same as `normalizeValues`, but
 * also recognizes the qualified-value wrapper `{ value, qualifiers }` the
 * form submits for a qualified property's value (DESIGN.md §4/§6 — detected
 * the same way the resolver does, by the presence of a `qualifiers` key):
 * trims/drops the wrapped `value` the same way a bare one would be, and
 * normalizes each declared qualifier's own array of values with the same
 * rule. A qualifier whose values all end up blank is dropped; a wrapper
 * whose qualifiers all end up empty collapses to a bare value — both
 * degrade a qualified-but-empty submission into exactly what an unqualified
 * one would have produced, rather than leaving redundant empty structure.
 */
function normalizePropertyValues(raw: unknown): unknown[] {
  if (raw === undefined || raw === null) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const out: unknown[] = [];
  for (const entry of arr) {
    if (!isWrapperObject(entry)) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed.length > 0) out.push(trimmed);
      } else {
        out.push(entry);
      }
      continue;
    }

    const value = typeof entry.value === 'string' ? entry.value.trim() : entry.value;
    if (typeof value === 'string' && value.length === 0) continue;

    const qualifiers: Record<string, unknown[]> = {};
    if (entry.qualifiers !== null && typeof entry.qualifiers === 'object') {
      for (const [qpid, qraw] of Object.entries(entry.qualifiers as Record<string, unknown>)) {
        const cleaned = normalizeValues(qraw);
        if (cleaned.length > 0) qualifiers[qpid] = cleaned;
      }
    }

    out.push(Object.keys(qualifiers).length > 0 ? { value, qualifiers } : value);
  }
  return out;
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
 * slots or the no-JS fallback's extra blank slot) are dropped — including
 * blank slots nested inside a qualified value's `qualifiers` object.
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
    properties[prop.pid] = normalizePropertyValues((rawProperties as Record<string, unknown>)[prop.pid]);
  }

  return { schema: schema.id, labels, descriptions, properties };
}
