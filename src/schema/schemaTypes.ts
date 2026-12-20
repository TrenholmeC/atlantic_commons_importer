import { z } from 'zod';

export const cardinalitySchema = z.object({
  min: z.number().int().min(0),
  max: z.number().int().positive().nullable(),
});

/**
 * A property's Wikibase datatype is intrinsic to the property itself (set
 * once on-wiki), not per schema — so this is also the shape of each entry
 * in the global `properties.json` config (see propertyRegistry.ts), shared
 * by every schema in a directory instead of repeated per property per
 * schema. See DESIGN.md §4.
 */
export const datatypeSchema = z.enum([
  'string',
  'monolingualtext',
  'url',
  'external-id',
  'wikibase-item',
  'wikibase-property',
  'quantity',
  'time',
  'globe-coordinate',
  'commonsMedia',
  'math',
  'geo-shape',
  'tabular-data',
  'musical-notation',
]);

export type Datatype = z.infer<typeof datatypeSchema>;

/**
 * Bilingual (`en`/`fr-ca`) text, `en` required and `fr-ca` optional since not
 * every string has a Canadian French translation yet (Canadian French — the
 * project's French, per DESIGN.md §1 — is the only French variant used
 * anywhere this shape appears). Used both for a property's own label
 * (properties.json, see `propertyLabelsSchema` below) and for an `ItemSchema`
 * own `label`/`description` (DESIGN.md §13), which are otherwise unrelated
 * but happen to need the exact same shape.
 */
export const localizedTextSchema = z.object({
  en: z.string(),
  'fr-ca': z.string().optional(),
});

export type LocalizedText = z.infer<typeof localizedTextSchema>;

/**
 * A property's label is likewise intrinsic to the property, not to any one
 * schema that uses it — so, like datatype, it lives in the global
 * properties.json instead of being repeated per schema.
 */
export const propertyLabelsSchema = localizedTextSchema;

export type PropertyLabels = LocalizedText;

/**
 * A qualifier attachable to individual values of a property's statements
 * (DESIGN.md §4/§6) — e.g. "instrument" qualifying one "performer" value.
 * Deliberately a separate, smaller schema from propertySpecSchema rather
 * than derived from it (that would be circular, since propertySpecSchema
 * itself references this one): qualifiers reuse the same datatype/label
 * enrichment from properties.json, cardinality, and the handful of
 * value-shaping fields that make sense for them, but never
 * `allowInlineCreation`/`inlineSchema` — qualifier values are resolved
 * value-only (plus `{label}` search), never inline-created; see §6.
 */
export const qualifierSpecSchema = z.object({
  pid: z.string().regex(/^P[1-9]\d*$/),
  datatype: datatypeSchema,
  labels: propertyLabelsSchema,
  cardinality: cardinalitySchema,
  precisionHint: z.enum(['year', 'month', 'day']).optional(),
  allowedValues: z.object({ instanceOf: z.array(z.string()) }).optional(),
  urlPatterns: z.array(z.string()).optional(),
});

export type QualifierSpec = z.infer<typeof qualifierSpecSchema>;

/** The on-disk shape of a qualifier entry: same minus `datatype`/`labels` (loader-enriched). */
export const rawQualifierSpecSchema = qualifierSpecSchema.omit({ datatype: true, labels: true });
export type RawQualifierSpec = z.infer<typeof rawQualifierSpecSchema>;

/**
 * A "ref" used by an `impliedStatements` entry (see `impliedStatementSchema`
 * below) to name one endpoint of the reciprocal statement: either `"$self"`
 * (the node the schema belongs to) or the pid of one of that same schema's
 * own properties, meaning "whichever node that property's value resolves to
 * on this node." Validated at schema-load time (loadSchemas.ts) against the
 * schema's own property list and against `properties.json`'s datatype.
 */
export const impliedStatementRefSchema = z
  .string()
  .refine((value) => value === '$self' || /^P[1-9]\d*$/.test(value), {
    message: 'Must be "$self" or a property pid (e.g. "P33").',
  });

export type ImpliedStatementRef = z.infer<typeof impliedStatementRefSchema>;

/**
 * A qualifier's `valueRef` accepts everything `impliedStatementRefSchema`
 * does (`"$self"` or a property pid, resolving to that property's target
 * node — only meaningful when the qualifier's own `pid` is itself
 * `wikibase-item`), plus one extra form: `"<pid>.<qualifierPid>"`, which
 * copies the *literal value* of `qualifierPid`, as already given on
 * `<pid>`'s own claim, verbatim onto the implied statement's qualifier —
 * e.g. carrying a "series ordinal" qualifier on "part of" over onto the
 * reciprocal "has part" statement. `<pid>` must be this entry's own
 * `subjectRef` or `valueRef` (so there's exactly one claim entry to copy
 * from); validated at schema-load time (loadSchemas.ts).
 */
export const impliedStatementQualifierRefSchema = z
  .string()
  .refine((value) => value === '$self' || /^P[1-9]\d*(\.P[1-9]\d*)?$/.test(value), {
    message: 'Must be "$self", a property pid (e.g. "P33"), or "P33.P34" to copy a qualifier\'s value.',
  });

export type ImpliedStatementQualifierRef = z.infer<typeof impliedStatementQualifierRefSchema>;

/**
 * One qualifier to attach to an implied statement (see
 * `impliedStatementSchema` below): `valueRef` resolves against the *same*
 * node the implied-statement declaration is being evaluated for — never
 * against the subject or value node themselves — using either the same
 * rules `subjectRef`/`valueRef` do, or the qualifier-value-copying form
 * (see `impliedStatementQualifierRefSchema` above).
 */
export const impliedStatementQualifierSchema = z.object({
  pid: z.string().regex(/^P[1-9]\d*$/),
  valueRef: impliedStatementQualifierRefSchema,
});

export type ImpliedStatementQualifierSpec = z.infer<typeof impliedStatementQualifierSchema>;

/**
 * Declares a reciprocal statement the resolver adds automatically, as a
 * second pass after the whole creation tree succeeds (DESIGN.md §6 /
 * docs/resolver.md), for every node created under this schema: resolves
 * `subjectRef` and `valueRef` (each `"$self"` or one of this schema's own
 * property pids) against that node, and — only when *both* resolve to the
 * QID of a node *also created in the same submission* (never a bare
 * pre-existing QID/`{id}`/`{label}` reference — see
 * src/resolver/impliedStatements.ts) — adds a `pid` statement on the
 * `subjectRef` item with the `valueRef` item as its value, optionally
 * qualified by `qualifiers`. Declared once at the schema root rather than
 * per property, since neither endpoint need be the property that happens
 * to carry the declaration.
 *
 * `pid`'s real on-wiki datatype, and every qualifier pid's, must be
 * `wikibase-item` — enforced at schema-load time (see loadSchemas.ts) —
 * since every value written is always "some node's QID".
 */
export const impliedStatementSchema = z.object({
  pid: z.string().regex(/^P[1-9]\d*$/),
  subjectRef: impliedStatementRefSchema,
  valueRef: impliedStatementRefSchema,
  qualifiers: z.array(impliedStatementQualifierSchema).optional(),
});

export type ImpliedStatementSpec = z.infer<typeof impliedStatementSchema>;

export const propertySpecSchema = z.object({
  pid: z.string().regex(/^P[1-9]\d*$/),
  datatype: datatypeSchema,
  labels: propertyLabelsSchema,
  cardinality: cardinalitySchema,
  default: z.array(z.unknown()).optional(),
  hidden: z.boolean().optional(),
  precisionHint: z.enum(['year', 'month', 'day']).optional(),
  allowedValues: z.object({ instanceOf: z.array(z.string()) }).optional(),
  allowInlineCreation: z.boolean().optional(),
  inlineSchema: z.string().optional(),
  /** Fallback regexes (each with one capture group) for extracting an external-id
   *  from a pasted URL when the property's on-wiki formatter URL doesn't match
   *  or is stale. See DESIGN.md §5.2. */
  urlPatterns: z.array(z.string()).optional(),
  /** Qualifiers a submitted value of this property may carry (DESIGN.md §4/§6). */
  qualifiers: z.array(qualifierSpecSchema).optional(),
});

export const itemSchemaSchema = z.object({
  id: z.string(),
  /** The schema's own display name/description (DESIGN.md §13), bilingual like a property's own `labels` — distinct from `labelLanguages`, which is which languages the *item being created* gets a label/description in. */
  label: localizedTextSchema,
  description: localizedTextSchema,
  labelLanguages: z.array(z.string()).min(1),
  instanceOf: z.array(z.string()).optional(),
  properties: z.array(propertySpecSchema),
  /** Reciprocal statements auto-added between same-tree items (see impliedStatementSchema above). */
  impliedStatements: z.array(impliedStatementSchema).optional(),
});

/**
 * The on-disk shape of a property entry inside a schema *.json file: same
 * as propertySpecSchema minus `datatype` and `labels` (loader-enriched from
 * properties.json — see loadSchemas.ts), and with its own `qualifiers`
 * entries (if any) in their raw, equally-unenriched shape.
 */
export const rawPropertySpecSchema = propertySpecSchema
  .omit({ datatype: true, labels: true, qualifiers: true })
  .extend({ qualifiers: z.array(rawQualifierSpecSchema).optional() });

/** The on-disk shape of a schema *.json file, before datatype enrichment. */
export const rawItemSchemaSchema = itemSchemaSchema.extend({
  properties: z.array(rawPropertySpecSchema),
});

export type Cardinality = z.infer<typeof cardinalitySchema>;
export type PropertySpec = z.infer<typeof propertySpecSchema>;
export type ItemSchema = z.infer<typeof itemSchemaSchema>;
export type RawPropertySpec = z.infer<typeof rawPropertySpecSchema>;
export type RawItemSchema = z.infer<typeof rawItemSchemaSchema>;
