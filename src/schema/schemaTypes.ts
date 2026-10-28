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

export const propertySpecSchema = z.object({
  pid: z.string().regex(/^P[1-9]\d*$/),
  datatype: datatypeSchema,
  label: z.string(),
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
 * as propertySpecSchema minus `datatype`, which the loader fills in from
 * the directory's properties.json instead (see loadSchemas.ts).
 */
export const rawPropertySpecSchema = propertySpecSchema.omit({ datatype: true });

/** The on-disk shape of a schema *.json file, before datatype enrichment. */
export const rawItemSchemaSchema = itemSchemaSchema.extend({
  properties: z.array(rawPropertySpecSchema),
});

export type Cardinality = z.infer<typeof cardinalitySchema>;
export type PropertySpec = z.infer<typeof propertySpecSchema>;
export type ItemSchema = z.infer<typeof itemSchemaSchema>;
export type RawPropertySpec = z.infer<typeof rawPropertySpecSchema>;
export type RawItemSchema = z.infer<typeof rawItemSchemaSchema>;
