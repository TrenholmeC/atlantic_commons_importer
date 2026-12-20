import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSchemas, SchemaRegistry } from './loadSchemas';

describe('loadSchemas', () => {
  it('loads and validates the bundled schema files', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    expect(schemas.get('song')?.label).toEqual({ en: 'Song', 'fr-ca': 'Chanson' });
  });

  it("requires a schema's own label/description to be bilingual objects, not plain strings", () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    const album = schemas.get('album');
    expect(album?.label).toEqual({ en: 'Album', 'fr-ca': 'Album' });
    expect(album?.description).toEqual({
      en: 'A collection of co-released songs.',
      'fr-ca': 'Une collection de chansons publiées ensemble.',
    });
  });

  it('does not require schemas to declare an "instance of" property entry', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    for (const schema of schemas.values()) {
      expect(schema.instanceOf?.length).toBeGreaterThan(0);
      expect(schema.properties.some((property) => property.labels.en === 'instance of')).toBe(false);
    }
  });

  it("rejects a schema whose label/description is a plain string instead of a bilingual { en, 'fr-ca'? } object", () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'non-bilingual-label'))).toThrow(
      /Expected object, received string/,
    );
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
    const partOf = schemas.get('song')?.properties.find((prop) => prop.pid === 'P33');
    expect(partOf?.qualifiers).toEqual([
      {
        pid: 'P34',
        datatype: 'string',
        labels: { en: 'series ordinal', 'fr-ca': 'series ordinal' },
        cardinality: { min: 1, max: 1 },
      },
    ]);
  });

  it('throws a clear error when a qualifier references a property missing from properties.json', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'unknown-qualifier-property'))).toThrow(
      /Unknown qualifier property "P98" \(on property "P33"\).*properties\.json/,
    );
  });

  it('carries impliedStatements through on the bundled schema (P33 "part of" implies P32 "has part")', () => {
    const schemas = loadSchemas(path.join(__dirname, 'schemas'));
    const song = schemas.get('song');
    expect(song?.impliedStatements).toEqual([
      {
        pid: 'P32',
        subjectRef: 'P33',
        valueRef: '$self',
        qualifiers: [{ pid: 'P34', valueRef: 'P33.P34' }],
      },
    ]);
  });

  it('throws a clear error when an impliedStatements pid references a property missing from properties.json', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'unknown-implied-statement-property'))).toThrow(
      /Unknown impliedStatements property "P97".*properties\.json/,
    );
  });

  it('rejects an impliedStatements pid whose real datatype is not wikibase-item', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'wrong-datatype-implied-statement'))).toThrow(
      /impliedStatements property "P34".*must have datatype "wikibase-item".*found "string"/,
    );
  });

  it('rejects an impliedStatements subjectRef/valueRef naming a property this schema never declares', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'undeclared-implied-statement-ref'))).toThrow(
      /impliedStatements subjectRef "P999".*is not a property declared by this schema/,
    );
  });

  it('rejects an impliedStatements subjectRef/valueRef naming a declared property whose datatype is not wikibase-item', () => {
    expect(() => loadSchemas(path.join(__dirname, '__fixtures__', 'wrong-datatype-implied-statement-ref'))).toThrow(
      /impliedStatements subjectRef "P34".*must reference a property with datatype "wikibase-item".*found "string"/,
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
