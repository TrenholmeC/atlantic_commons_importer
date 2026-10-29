import { describe, expect, it } from 'vitest';
import type { ItemSchema } from '../../schema/schemaTypes';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import { translator } from '../../i18n/translations';
import { renderFieldsHtml, toRenderedField } from './renderFields';

function fakeRegistry(schemas: ItemSchema[]): SchemaRegistry {
  const map = new Map(schemas.map((s) => [s.id, s]));
  return { get: (id: string) => map.get(id), list: () => Array.from(map.values()) } as unknown as SchemaRegistry;
}

const songSchema: ItemSchema = {
  id: 'song',
  label: 'Song',
  description: 'A song.',
  labelLanguages: ['en', 'fr-ca'],
  instanceOf: ['Q1062'],
  properties: [
    {
      pid: 'P33',
      datatype: 'wikibase-item',
      labels: { en: 'part of', 'fr-ca': 'fait partie de' },
      cardinality: { min: 1, max: 1 },
      allowInlineCreation: true,
      inlineSchema: 'song',
    },
    { pid: 'P26', datatype: 'wikibase-item', labels: { en: 'performer' }, cardinality: { min: 1, max: 1 } },
  ],
};

const albumSchema: ItemSchema = {
  id: 'album',
  label: 'Album',
  description: 'An album.',
  labelLanguages: ['en', 'fr-ca'],
  instanceOf: ['Q1056'],
  properties: [
    {
      pid: 'P32',
      datatype: 'wikibase-item',
      labels: { en: 'has part', 'fr-ca': 'a pour partie' },
      cardinality: { min: 0, max: null },
      allowInlineCreation: true,
      inlineSchema: 'song',
      qualifiers: [{ pid: 'P34', datatype: 'string', labels: { en: 'series ordinal' }, cardinality: { min: 1, max: 1 } }],
    },
  ],
};

const t = translator('en');

describe('toRenderedField', () => {
  it('builds inlineForm from the inline schema\'s own properties when allowInline is true', () => {
    const registry = fakeRegistry([albumSchema, songSchema]);
    const field = toRenderedField(albumSchema.properties[0], registry, true);

    expect(field.inlineForm).toBeDefined();
    expect(field.inlineForm?.schemaId).toBe('song');
    expect(field.inlineForm?.schemaLabel).toBe('Song');
    expect(field.inlineForm?.labelLanguages).toEqual(['en', 'fr-ca']);
    expect(field.inlineForm?.fields.map((f) => f.pid)).toEqual(['P33', 'P26']);
  });

  it('does not build inlineForm when allowInline is false (depth cap)', () => {
    const registry = fakeRegistry([albumSchema, songSchema]);
    const field = toRenderedField(albumSchema.properties[0], registry, false);
    expect(field.inlineForm).toBeUndefined();
  });

  it('never recurses a second level: the inline schema\'s own inline-creatable field has no inlineForm of its own', () => {
    const registry = fakeRegistry([albumSchema, songSchema]);
    const field = toRenderedField(albumSchema.properties[0], registry, true);
    const nestedPartOf = field.inlineForm?.fields.find((f) => f.pid === 'P33');
    expect(nestedPartOf?.allowInlineCreation).toBe(true); // still declared...
    expect(nestedPartOf?.inlineForm).toBeUndefined(); // ...but never expanded.
  });

  it('omits inlineForm entirely when the schema has no properties with allowInlineCreation', () => {
    const registry = fakeRegistry([songSchema]);
    const field = toRenderedField(songSchema.properties[1], registry, true); // P26, plain
    expect(field.inlineForm).toBeUndefined();
  });

  it('always populates qualifierFields regardless of the property\'s own repeatability (the lifted restriction)', () => {
    const registry = fakeRegistry([albumSchema, songSchema]);
    const field = toRenderedField(albumSchema.properties[0], registry, true);
    expect(field.repeatable).toBe(true);
    expect(field.qualifierFields.map((q) => q.pid)).toEqual(['P34']);
  });
});

describe('renderFieldsHtml', () => {
  it('renders a repeatable, qualified, inline-creatable field with the indexed wrapper shape', () => {
    const registry = fakeRegistry([albumSchema, songSchema]);
    const fields = albumSchema.properties.map((p) => toRenderedField(p, registry, true));
    const html = renderFieldsHtml(fields, 'en', t);

    expect(html).toContain('data-repeatable="1"');
    expect(html).toMatch(/repeat-group" data-pid="P32" data-next-index="1"/);
    expect(html).toContain('name="properties[P32][0][value]"');
    expect(html).toContain('name="properties[P32][0][qualifiers][P34][]"');
    // The <template> uses the clone-time placeholder throughout, including in the toggle's own name.
    expect(html).toContain('<template data-pid="P32">');
    expect(html).toContain('name="inline-toggle-P32-__IDX__"');
    expect(html).toContain('name="properties[P32][__IDX__][value]"');
    expect(html).toContain('name="properties[P32][__IDX__][qualifiers][P34][]"');
  });

  it('renders the existing/create-new toggle and nested sub-form fields for an inline-creatable field', () => {
    const registry = fakeRegistry([albumSchema, songSchema]);
    const fields = albumSchema.properties.map((p) => toRenderedField(p, registry, true));
    const html = renderFieldsHtml(fields, 'en', t);

    expect(html).toContain('name="inline-toggle-P32-0" value="existing" checked');
    expect(html).toContain('name="inline-toggle-P32-0" value="create"');
    expect(html).toContain('data-role="inline-create-form"');
    expect(html).not.toContain('hidden'); // always visible without JS — see renderFields.ts.
    expect(html).toContain('name="properties[P32][0][create][labels][en]"');
    expect(html).toContain('name="properties[P32][0][create][labels][fr-ca]"');
    expect(html).toContain('name="properties[P32][0][create][descriptions][en]"');
    // The nested song's own "part of" renders as a plain value (it declares no qualifiers in this fixture) — no nested toggle, no further inlineForm.
    expect(html).toContain('name="properties[P32][0][create][properties][P33][]"');
    expect(html).not.toContain('inline-toggle-P32-0-create');
    expect(html).toContain('name="properties[P32][0][create][properties][P26][]"');
  });

  it('nests the inline schema\'s own qualifier under [create][properties][pid], not a mangled outer path', () => {
    // Regression test: an earlier version of renderNestedField's qualifier
    // wiring double-wrapped the nested path, producing a garbage name like
    // properties[properties-P32--0--create--properties-P33-][0][qualifiers][P34][].
    const songWithQualifiedPartOf: ItemSchema = {
      ...songSchema,
      properties: [
        {
          ...songSchema.properties[0],
          qualifiers: [{ pid: 'P45', datatype: 'string', labels: { en: 'note' }, cardinality: { min: 0, max: 1 } }],
        },
        songSchema.properties[1],
      ],
    };
    const registry = fakeRegistry([albumSchema, songWithQualifiedPartOf]);
    const fields = albumSchema.properties.map((p) => toRenderedField(p, registry, true));
    const html = renderFieldsHtml(fields, 'en', t);

    expect(html).toContain('name="properties[P32][0][create][properties][P33][0][qualifiers][P45][]"');
    expect(html).not.toContain('properties[properties');
  });

  it('leaves a plain (non-qualified, non-inline) field rendering exactly as before', () => {
    const plainOnly: ItemSchema = {
      id: 'widget',
      label: 'Widget',
      description: 'A widget.',
      labelLanguages: ['en'],
      instanceOf: ['Q1'],
      properties: [{ pid: 'P99', datatype: 'string', labels: { en: 'note' }, cardinality: { min: 0, max: null } }],
    };
    const registry = fakeRegistry([plainOnly]);
    const fields = plainOnly.properties.map((p) => toRenderedField(p, registry, true));
    const html = renderFieldsHtml(fields, 'en', t);

    expect(html).toContain('name="properties[P99][]"');
    expect(html).not.toContain('qualifiers');
    expect(html).not.toContain('inline-create');
  });
});
