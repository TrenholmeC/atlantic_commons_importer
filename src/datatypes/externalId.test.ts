import { describe, expect, it, vi } from 'vitest';
import type { WikibaseApiClient, PropertyMetadata } from '../wikibase/apiClient';
import { externalIdParser } from './externalId';
import { ValidationError } from './types';
import type { PropertySpec } from '../schema/schemaTypes';

function fakeWikibase(metadata: PropertyMetadata): WikibaseApiClient {
  return {
    getPropertyMetadata: vi.fn(async () => metadata),
  } as unknown as WikibaseApiClient;
}

const orcidProperty: PropertySpec = {
  pid: 'P40',
  datatype: 'external-id',
  labels: { en: 'ORCID iD' },
  cardinality: { min: 0, max: 1 },
};

describe('externalIdParser', () => {
  it('accepts a bare id unchanged when no wikibase client is on the context', async () => {
    await expect(externalIdParser.parse('0000-0001-2345-6789', { pid: 'P40' })).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'string', value: '0000-0001-2345-6789' },
    });
  });

  it('extracts the id from a URL using the property formatter URL', async () => {
    const wikibase = fakeWikibase({ pid: 'P40', formatterUrl: 'https://orcid.org/$1' });
    await expect(
      externalIdParser.parse('https://orcid.org/0000-0001-2345-6789', { pid: 'P40', wikibase }),
    ).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'string', value: '0000-0001-2345-6789' },
    });
  });

  it('falls back to the schema-configured urlPatterns when the formatter URL does not match', async () => {
    const wikibase = fakeWikibase({ pid: 'P40', formatterUrl: 'https://stale.example/$1' });
    const property: PropertySpec = { ...orcidProperty, urlPatterns: ['https?://orcid\\.org/(.+)'] };
    await expect(
      externalIdParser.parse('https://orcid.org/0000-0001-2345-6789', { pid: 'P40', wikibase, property }),
    ).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'string', value: '0000-0001-2345-6789' },
    });
  });

  it('rejects a URL it cannot extract an id from', async () => {
    const wikibase = fakeWikibase({ pid: 'P40', label: 'ORCID iD', formatterUrl: 'https://orcid.org/$1' });
    await expect(
      externalIdParser.parse('https://example.com/not-orcid', { pid: 'P40', wikibase }),
    ).rejects.toThrow(/Could not extract an id.*ORCID iD/);
  });

  it('rejects a URL when there is no wikibase client to resolve it against', async () => {
    await expect(externalIdParser.parse('https://orcid.org/0000-0001-2345-6789', { pid: 'P40' })).rejects.toThrow(
      ValidationError,
    );
  });

  it('validates the result against the property format-regex constraint', async () => {
    const wikibase = fakeWikibase({ pid: 'P40', label: 'ORCID iD', formatRegex: '^\\d{4}-\\d{4}-\\d{4}-\\d{3}[\\dX]$' });
    await expect(externalIdParser.parse('not-a-valid-orcid', { pid: 'P40', wikibase })).rejects.toThrow(
      /doesn't match the expected format/,
    );
    await expect(
      externalIdParser.parse('0000-0001-2345-6789', { pid: 'P40', wikibase }),
    ).resolves.toEqual({ snakType: 'value', dataValue: { type: 'string', value: '0000-0001-2345-6789' } });
  });

  it('rejects empty input', async () => {
    await expect(externalIdParser.parse('   ', { pid: 'P40' })).rejects.toThrow(ValidationError);
  });

  it('formats a parsed value back to its plain id', async () => {
    const parsed = await externalIdParser.parse('0000-0001-2345-6789', { pid: 'P40' });
    await expect(externalIdParser.format(parsed, { pid: 'P40' })).resolves.toBe('0000-0001-2345-6789');
  });
});
