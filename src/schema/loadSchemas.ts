import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { itemSchemaSchema, rawItemSchemaSchema, type ItemSchema, type RawQualifierSpec } from './schemaTypes';
import { loadPropertyRegistry, type PropertyRegistry } from './propertyRegistry';

const PROPERTIES_FILE = 'properties.json';

function enrichQualifier(qualifier: RawQualifierSpec, registry: PropertyRegistry, schemaId: string, propertyPid: string, file: string, dir: string) {
  const definition = registry.get(qualifier.pid);
  if (!definition) {
    throw new Error(
      `Unknown qualifier property "${qualifier.pid}" (on property "${propertyPid}") referenced by schema "${schemaId}" in ${file} — ` +
        `add it to ${PROPERTIES_FILE} in ${dir}.`,
    );
  }
  return { ...qualifier, datatype: definition.datatype, labels: definition.labels };
}

export function loadSchemas(dir: string = path.join(__dirname, 'schemas')): Map<string, ItemSchema> {
  const propertyRegistry = loadPropertyRegistry(dir);
  const schemas = new Map<string, ItemSchema>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === PROPERTIES_FILE) continue;
    const raw = JSON.parse(readFileSync(path.join(dir, file), 'utf-8'));
    const rawSchema = rawItemSchemaSchema.parse(raw);

    const properties = rawSchema.properties.map((prop) => {
      const definition = propertyRegistry.get(prop.pid);
      if (!definition) {
        throw new Error(
          `Unknown property "${prop.pid}" referenced by schema "${rawSchema.id}" in ${file} — ` +
            `add it to ${PROPERTIES_FILE} in ${dir}.`,
        );
      }
      const qualifiers = prop.qualifiers?.map((q) => enrichQualifier(q, propertyRegistry, rawSchema.id, prop.pid, file, dir));
      return {
        ...prop,
        datatype: definition.datatype,
        labels: definition.labels,
        ...(qualifiers ? { qualifiers } : {}),
      };
    });

    const parsed = itemSchemaSchema.parse({ ...rawSchema, properties });
    if (schemas.has(parsed.id)) {
      throw new Error(`Duplicate schema id "${parsed.id}" in ${file}`);
    }
    schemas.set(parsed.id, parsed);
  }
  return schemas;
}

export class SchemaRegistry {
  private readonly schemas: Map<string, ItemSchema>;

  constructor(dir?: string) {
    this.schemas = loadSchemas(dir);
  }

  get(id: string): ItemSchema | undefined {
    return this.schemas.get(id);
  }

  list(): ItemSchema[] {
    return Array.from(this.schemas.values());
  }
}
