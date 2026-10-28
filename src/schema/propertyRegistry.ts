import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { datatypeSchema, propertyLabelsSchema } from './schemaTypes';

/**
 * properties.json maps each PID used by the schemas in its directory to
 * its Wikibase datatype and labels — both defined once, instead of
 * repeated on every schema's property entry. See DESIGN.md §4.
 */
export const propertyDefinitionSchema = z.object({
  datatype: datatypeSchema,
  labels: propertyLabelsSchema,
});

export const propertiesFileSchema = z.record(z.string().regex(/^P[1-9]\d*$/), propertyDefinitionSchema);

export type PropertyDefinition = z.infer<typeof propertyDefinitionSchema>;
export type PropertyRegistry = Map<string, PropertyDefinition>;

/**
 * Loads `${dir}/properties.json`. A directory with no properties.json (e.g.
 * a test fixture whose schemas declare no properties at all) simply yields
 * an empty registry, rather than erroring.
 */
export function loadPropertyRegistry(dir: string): PropertyRegistry {
  const file = path.join(dir, 'properties.json');
  if (!existsSync(file)) {
    return new Map();
  }
  const raw = JSON.parse(readFileSync(file, 'utf-8'));
  const parsed = propertiesFileSchema.parse(raw);
  return new Map(Object.entries(parsed));
}
