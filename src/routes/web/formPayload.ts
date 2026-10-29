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

/**
 * Detects the form's own `{ value, qualifiers?, create? }` row wrapper,
 * as opposed to a bare `{ create: {...} }` object that might legitimately
 * appear as a value in its own right (the resolver's own inline-create
 * value shape, used directly e.g. via the JSON API) — the form always
 * submits its existing-item `value` input alongside `create` (see
 * `src/routes/web/renderFields.ts`), even when create-mode is selected, so
 * `create` only means "this is our row wrapper" when a sibling `value`
 * key is also present; `qualifiers` alone is as unambiguous as before,
 * since no bare value the resolver accepts has ever used that key.
 */
function isWrapperObject(value: unknown): value is { value?: unknown; qualifiers?: unknown; create?: unknown } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return 'qualifiers' in value || ('create' in value && 'value' in value);
}

/** Trims strings, drops blank entries; non-strings (e.g. a future wikibase-item picker's `{id}`) pass through untouched. */
function normalizeValues(raw: unknown): unknown[] {
  if (raw === undefined || raw === null) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr
    .filter((v) => !(typeof v === 'string' && v.trim().length === 0))
    .map((v) => (typeof v === 'string' ? v.trim() : v));
}

/** Same trim/drop-blank rule as `normalizeLangMap`, but over whatever language keys are actually present rather than a fixed whitelist — the inline-create sub-form only ever submits the inline schema's own `labelLanguages`, so there's nothing to filter against here. */
function normalizeAnyLangMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === null || typeof raw !== 'object') return out;
  for (const [lang, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim().length > 0) out[lang] = value.trim();
  }
  return out;
}

/**
 * Recognizes the inline-item-creation sub-form an `allowInlineCreation`
 * field's value-row submits under its `create` key (docs/web-form.md
 * "Inline item creation") and, if it actually has a label (the one thing
 * an item can't be created without), builds the `{ create: {...} }` value
 * the resolver's `wikibaseItem` parser already recognizes (DESIGN.md §6) —
 * otherwise `undefined`, so the caller falls back to the row's plain
 * existing-item `value` instead. Property values inside `create` are
 * normalized the same flat way a top-level property's are; nested
 * `allowInlineCreation`/qualifiers aren't possible here since the form
 * caps inline creation at one level (`src/routes/web/renderFields.ts`).
 */
function normalizeInlineCreate(raw: unknown): { create: Record<string, unknown> } | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;

  const labels = normalizeAnyLangMap(record.labels);
  if (Object.keys(labels).length === 0) return undefined;

  const descriptions = normalizeAnyLangMap(record.descriptions);
  const properties: Record<string, unknown[]> = {};
  if (record.properties !== null && typeof record.properties === 'object') {
    for (const [pid, rawValues] of Object.entries(record.properties as Record<string, unknown>)) {
      // A nested property can itself be qualified (e.g. song's own "part
      // of" when creating a song inline under an album — docs/web-form.md)
      // and so needs the same { value, qualifiers } unwrapping/collapsing
      // normalizePropertyValues() does for a top-level property, not just
      // the flat trim-and-drop-blanks normalizeValues() does.
      const cleaned = normalizePropertyValues(rawValues);
      if (cleaned.length > 0) properties[pid] = cleaned;
    }
  }

  return {
    create: {
      labels,
      ...(Object.keys(descriptions).length > 0 ? { descriptions } : {}),
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    },
  };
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
 *
 * The same wrapper also recognizes a `create` key (an `allowInlineCreation`
 * field's inline-create sub-form — see `normalizeInlineCreate` above): when
 * present and non-blank, it takes priority over the row's plain `value`
 * (typing a label is a clearer signal of intent than an incidentally
 * non-empty existing-item input left over from switching modes).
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

    const inlineCreate = normalizeInlineCreate(entry.create);
    let value: unknown;
    if (inlineCreate) {
      value = inlineCreate;
    } else {
      const trimmed = typeof entry.value === 'string' ? entry.value.trim() : entry.value;
      if (typeof trimmed === 'string' && trimmed.length === 0) continue;
      value = trimmed;
    }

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
