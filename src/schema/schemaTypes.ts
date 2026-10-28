import { z } from 'zod';

export const cardinalitySchema = z.object({
  min: z.number().int().min(0),
  max: z.number().int().positive().nullable(),
});

export const propertySpecSchema = z.object({
  pid: z.string().regex(/^P[1-9]\d*$/),
  datatype: z.enum([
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
  ]),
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

export type Cardinality = z.infer<typeof cardinalitySchema>;
export type PropertySpec = z.infer<typeof propertySpecSchema>;
export type ItemSchema = z.infer<typeof itemSchemaSchema>;
