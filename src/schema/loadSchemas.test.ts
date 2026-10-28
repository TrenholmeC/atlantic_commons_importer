import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSchemas, SchemaRegistry } from './loadSchemas';

describe('loadSchemas', () => {
  it('loads and validates the bundled schema files', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    expect(schemas.get('song')?.label).toBe('Song');
  });

  it('does not require schemas to declare an "instance of" property entry', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    for (const schema of schemas.values()) {
      expect(schema.instanceOf?.length).toBeGreaterThan(0);
      expect(schema.properties.some((property) => property.label === 'instance of')).toBe(false);
    }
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
    expect(registry.get('song')?.id).toBe('song');
    expect(registry.get('missing')).toBeUndefined();
    expect(registry.list().map((schema) => schema.id)).toEqual(expect.arrayContaining(['song']));
  });
});
