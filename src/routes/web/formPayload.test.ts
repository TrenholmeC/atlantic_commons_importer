import { describe, expect, it } from 'vitest';
import type { ItemSchema } from '../../schema/schemaTypes';
import { buildItemPayload } from './formPayload';

const songSchema: ItemSchema = {
  id: 'song',
  label: 'Song',
  description: 'A stand alone song or a track from an album.',
  labelLanguages: ['en', 'fr-ca'],
  instanceOf: ['Q1062'],
  properties: [
    { pid: 'P33', datatype: 'wikibase-item', labels: { en: 'part of' }, cardinality: { min: 1, max: 1 } },
    { pid: 'P26', datatype: 'wikibase-item', labels: { en: 'performer' }, cardinality: { min: 1, max: 1 } },
    {
      pid: 'P35',
      datatype: 'external-id',
      labels: { en: 'YouTube video ID' },
      cardinality: { min: 0, max: null },
    },
  ],
};

describe('buildItemPayload', () => {
  it('builds the documented payload shape with every property value as an array', () => {
    const payload = buildItemPayload(songSchema, {
      labels: { en: 'Example Song', 'fr-ca': 'Chanson Exemple' },
      descriptions: { en: 'a song' },
      properties: {
        P33: 'Q100',
        P26: 'Q200',
        P35: ['abc123', 'def456'],
      },
    });

    expect(payload).toEqual({
      schema: 'song',
      labels: { en: 'Example Song', 'fr-ca': 'Chanson Exemple' },
      descriptions: { en: 'a song' },
      properties: {
        P33: ['Q100'],
        P26: ['Q200'],
        P35: ['abc123', 'def456'],
      },
    });
  });

  it('wraps a single-value string into a one-element array', () => {
    const payload = buildItemPayload(songSchema, {
      labels: { en: 'X' },
      properties: { P33: 'Q1', P26: 'Q2' },
    });
    expect(payload.properties.P33).toEqual(['Q1']);
    expect(payload.properties.P26).toEqual(['Q2']);
  });

  it('drops empty/whitespace-only slots left over from unfilled "add another" rows', () => {
    const payload = buildItemPayload(songSchema, {
      labels: { en: 'X' },
      properties: { P33: 'Q1', P26: 'Q2', P35: ['abc123', '', '   '] },
    });
    expect(payload.properties.P35).toEqual(['abc123']);
  });

  it('includes every schema property key even when nothing was submitted for it', () => {
    const payload = buildItemPayload(songSchema, {
      labels: { en: 'X' },
      properties: { P33: 'Q1', P26: 'Q2' },
    });
    expect(payload.properties).toHaveProperty('P35');
    expect(payload.properties.P35).toEqual([]);
  });

  it('omits languages not present or blank, and trims whitespace', () => {
    const payload = buildItemPayload(songSchema, {
      labels: { en: '  Trimmed  ', fr: '   ' },
      properties: { P33: 'Q1', P26: 'Q2' },
    });
    expect(payload.labels).toEqual({ en: 'Trimmed' });
  });

  it('handles a completely empty submission without throwing', () => {
    const payload = buildItemPayload(songSchema, {});
    expect(payload).toEqual({
      schema: 'song',
      labels: {},
      descriptions: {},
      properties: { P33: [], P26: [], P35: [] },
    });
  });

  it('passes non-string values (e.g. future inline-create objects) through untouched', () => {
    const payload = buildItemPayload(songSchema, {
      labels: { en: 'X' },
      properties: { P33: { id: 'Q1' }, P26: [{ create: { schema: 'organization' } }] },
    });
    expect(payload.properties.P33).toEqual([{ id: 'Q1' }]);
    expect(payload.properties.P26).toEqual([{ create: { schema: 'organization' } }]);
  });
});
