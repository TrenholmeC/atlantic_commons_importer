import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { itemSchemaSchema, rawItemSchemaSchema, type ItemSchema } from './schemaTypes';
import { loadPropertyRegistry } from './propertyRegistry';

const PROPERTIES_FILE = 'properties.json';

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
      return { ...prop, datatype: definition.datatype, labels: definition.labels };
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
