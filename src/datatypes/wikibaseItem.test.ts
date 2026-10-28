import { describe, expect, it } from 'vitest';
import { wikibaseItemParser } from './wikibaseItem';
import { ValidationError } from './types';
import type { ParseContext } from './types';
import type { ItemSchema } from '../schema/schemaTypes';
import type { SchemaRegistry } from '../schema/loadSchemas';

function fakeRegistry(schemas: ItemSchema[]): SchemaRegistry {
  const map = new Map(schemas.map((s) => [s.id, s]));
  return { get: (id: string) => map.get(id), list: () => Array.from(map.values()) } as unknown as SchemaRegistry;
}

const organizationSchema: ItemSchema = {
  id: 'organization',
  label: 'Organization',
  description: 'An organization.',
  labelLanguages: ['en'],
  instanceOf: ['Q50'],
  properties: [],
};

function ctxFor(overrides: Partial<ParseContext> = {}): ParseContext {
  return { pid: 'P18', ...overrides };
}

describe('wikibaseItemParser.parse', () => {
  it('accepts a bare QID string', async () => {
    await expect(wikibaseItemParser.parse('Q100', ctxFor())).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'wikibase-entityid', value: { id: 'Q100' } },
    });
  });

  it('rejects a malformed bare string', async () => {
    await expect(wikibaseItemParser.parse('Q0', ctxFor())).rejects.toThrow(ValidationError);
    await expect(wikibaseItemParser.parse('not-a-qid', ctxFor())).rejects.toThrow(ValidationError);
  });

  it('accepts { id: "Q..." }', async () => {
    await expect(wikibaseItemParser.parse({ id: 'Q200' }, ctxFor())).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'wikibase-entityid', value: { id: 'Q200' } },
    });
  });

  it('rejects { id } with a malformed id', async () => {
    await expect(wikibaseItemParser.parse({ id: 'nope' }, ctxFor())).rejects.toThrow(ValidationError);
  });

  it('accepts { label: "..." } as a pending-label placeholder', async () => {
    await expect(wikibaseItemParser.parse({ label: 'Alexander Graham Bell' }, ctxFor())).resolves.toEqual({
      snakType: 'pending-label',
      searchLabel: 'Alexander Graham Bell',
    });
  });

  it('rejects an empty label', async () => {
    await expect(wikibaseItemParser.parse({ label: '   ' }, ctxFor())).rejects.toThrow(ValidationError);
  });

  it('accepts { "$ref": "org1" } as a pending-ref placeholder', async () => {
    await expect(wikibaseItemParser.parse({ $ref: 'org1' }, ctxFor())).resolves.toEqual({
      snakType: 'pending-ref',
      refId: 'org1',
    });
  });

  it('accepts a { create } object when inline creation is permitted', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
        allowInlineCreation: true,
        inlineSchema: 'organization',
      },
      schemas: fakeRegistry([organizationSchema]),
    });

    const result = await wikibaseItemParser.parse(
      { create: { labels: { en: 'Bedford Institute of Oceanography' }, properties: { P23: ['Q50'] } } },
      ctx,
    );

    expect(result.snakType).toBe('pending-create');
    expect(result.createSpec?.schemaId).toBe('organization');
    expect(result.createSpec?.labels).toEqual({ en: 'Bedford Institute of Oceanography' });
    expect(result.createSpec?.properties).toEqual({ P23: ['Q50'] });
  });

  it('accepts an explicit create.schema that matches the property default', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
        allowInlineCreation: true,
        inlineSchema: 'organization',
      },
      schemas: fakeRegistry([organizationSchema]),
    });

    const result = await wikibaseItemParser.parse(
      { create: { schema: 'organization', labels: { en: 'Fundy Research Co.' } } },
      ctx,
    );
    expect(result.createSpec?.schemaId).toBe('organization');
  });

  it('rejects { create } when the property does not allow inline creation', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
      },
    });
    await expect(
      wikibaseItemParser.parse({ create: { labels: { en: 'X' } } }, ctx),
    ).rejects.toThrow(ValidationError);
  });

  it('rejects { create } when create.schema conflicts with the configured inlineSchema', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
        allowInlineCreation: true,
        inlineSchema: 'organization',
      },
      schemas: fakeRegistry([organizationSchema]),
    });
    await expect(
      wikibaseItemParser.parse({ create: { schema: 'person', labels: { en: 'X' } } }, ctx),
    ).rejects.toThrow(ValidationError);
  });

  it('rejects { create } referencing a schema that does not exist', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
        allowInlineCreation: true,
        inlineSchema: 'organization',
      },
      schemas: fakeRegistry([]),
    });
    await expect(
      wikibaseItemParser.parse({ create: { labels: { en: 'X' } } }, ctx),
    ).rejects.toThrow(ValidationError);
  });

  it('preserves a local $id for later $ref substitution', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
        allowInlineCreation: true,
        inlineSchema: 'organization',
      },
      schemas: fakeRegistry([organizationSchema]),
    });
    const result = await wikibaseItemParser.parse(
      { create: { $id: 'org1', labels: { en: 'Bedford Institute of Oceanography' } } },
      ctx,
    );
    expect(result.createSpec?.localId).toBe('org1');
  });

  it('rejects unrecognized shapes', async () => {
    await expect(wikibaseItemParser.parse(42, ctxFor())).rejects.toThrow(ValidationError);
    await expect(wikibaseItemParser.parse(null, ctxFor())).rejects.toThrow(ValidationError);
    await expect(wikibaseItemParser.parse({ foo: 'bar' }, ctxFor())).rejects.toThrow(ValidationError);
    await expect(wikibaseItemParser.parse(['Q1'], ctxFor())).rejects.toThrow(ValidationError);
  });
});

describe('wikibaseItemParser.format', () => {
  it('formats a resolved value back to its QID', async () => {
    const parsed = await wikibaseItemParser.parse('Q100', ctxFor());
    await expect(wikibaseItemParser.format(parsed, ctxFor())).resolves.toBe('Q100');
  });

  it('formats a pending-create placeholder descriptively', async () => {
    const ctx = ctxFor({
      property: {
        pid: 'P18',
        datatype: 'wikibase-item',
        labels: { en: 'employer' },
        cardinality: { min: 0, max: null },
        allowInlineCreation: true,
        inlineSchema: 'organization',
      },
      schemas: fakeRegistry([organizationSchema]),
    });
    const parsed = await wikibaseItemParser.parse({ create: { labels: { en: 'Fundy Research Co.' } } }, ctx);
    await expect(wikibaseItemParser.format(parsed, ctxFor())).resolves.toContain('Fundy Research Co.');
  });
});
