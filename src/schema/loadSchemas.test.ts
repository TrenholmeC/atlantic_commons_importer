import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSchemas, SchemaRegistry } from './loadSchemas';

describe('loadSchemas', () => {
  it('loads and validates the bundled schema files', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    expect(schemas.get('person')?.label).toBe('Person');
    expect(schemas.get('organization')?.label).toBe('Organization');
  });

  it('throws when two files declare the same schema id', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'duplicate'))).toThrow(
      /Duplicate schema id "dup"/,
    );
  });
});

describe('SchemaRegistry', () => {
  it('exposes get() and list() over the loaded schemas', () => {
    const registry = new SchemaRegistry(path.join(__dirname, 'schemas'));
    expect(registry.get('person')?.id).toBe('person');
    expect(registry.get('missing')).toBeUndefined();
    expect(registry.list().map((schema) => schema.id).sort()).toEqual(['organization', 'person']);
  });
});
