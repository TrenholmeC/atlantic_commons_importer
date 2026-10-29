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
      expect(schema.properties.some((property) => property.labels.en === 'instance of')).toBe(false);
    }
  });

  it('throws when two files declare the same schema id', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'duplicate'))).toThrow(
      /Duplicate schema id "dup"/,
    );
  });

  it('enriches each property with its datatype and labels from the directory\'s properties.json', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    const song = schemas.get('song');
    const byPid = new Map(song?.properties.map((prop) => [prop.pid, prop]));
    expect(byPid.get('P33')?.datatype).toBe('wikibase-item');
    expect(byPid.get('P26')?.datatype).toBe('wikibase-item');
    expect(byPid.get('P35')?.datatype).toBe('external-id');
    expect(byPid.get('P26')?.labels).toEqual({ en: 'performer', 'fr-ca': 'interprète' });
  });

  it('uses Canadian French (fr-ca), not plain French, for the bundled schema', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    expect(schemas.get('song')?.labelLanguages).toContain('fr-ca');
    expect(schemas.get('song')?.labelLanguages).not.toContain('fr');
  });

  it('throws a clear error when a schema references a property missing from properties.json', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'unknown-property'))).toThrow(
      /Unknown property "P99".*properties\.json/,
    );
  });

  it('enriches a property\'s qualifiers with datatype and labels too', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    const performer = schemas.get('song')?.properties.find((prop) => prop.pid === 'P26');
    expect(performer?.qualifiers).toEqual([
      {
        pid: 'P45',
        datatype: 'wikibase-item',
        labels: { en: 'instrument', 'fr-ca': 'instrument' },
        cardinality: { min: 0, max: null },
      },
    ]);
  });

  it('throws a clear error when a qualifier references a property missing from properties.json', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'unknown-qualifier-property'))).toThrow(
      /Unknown qualifier property "P98" \(on property "P33"\).*properties\.json/,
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
