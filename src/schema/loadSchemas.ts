import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { itemSchemaSchema, type ItemSchema } from './schemaTypes';

export function loadSchemas(dir: string = path.join(__dirname, 'schemas')): Map<string, ItemSchema> {
  const schemas = new Map<string, ItemSchema>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const raw = JSON.parse(readFileSync(path.join(dir, file), 'utf-8'));
    const parsed = itemSchemaSchema.parse(raw);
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
