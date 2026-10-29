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
 * A property's label is likewise intrinsic to the property, not to any one
 * schema that uses it — so, like datatype, it lives in the global
 * properties.json instead of being repeated per schema. `en` is required;
 * `fr-ca` (Canadian French — the project's French, per DESIGN.md §1) is
 * optional since not every property has a translation yet.
 */
export const propertyLabelsSchema = z.object({
  en: z.string(),
  'fr-ca': z.string().optional(),
});

export type PropertyLabels = z.infer<typeof propertyLabelsSchema>;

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
  label: z.string(),
  description: z.string(),
  labelLanguages: z.array(z.string()).min(1),
  instanceOf: z.array(z.string()).optional(),
  properties: z.array(propertySpecSchema),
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
