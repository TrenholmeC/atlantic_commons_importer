import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemSchema } from '../schema/schemaTypes';
import type { SchemaRegistry } from '../schema/loadSchemas';
import type { WikibaseApiClient, CreatedItem, SearchHit, PropertyMetadata } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';

vi.mock('../config', () => ({
  config: {
    wikibaseBaseUrl: 'https://wiki.example',
    authMode: 'oauth',
    oauth: { clientId: '', clientSecret: '', redirectUri: '' },
    bot: { username: '', password: '' },
    wikibasePids: { instanceOf: 'P10', formatterUrl: '', formatRegex: '' },
  },
}));

import { ResolverValidationError, resolveItem, type ResolveItemInput, type ResolverDeps } from './itemResolver';

async function expectValidationError(deps: ResolverDeps, input: ResolveItemInput): Promise<ResolverValidationError> {
  try {
    await resolveItem(deps, input);
  } catch (err) {
    if (err instanceof ResolverValidationError) return err;
    throw err;
  }
  throw new Error('expected resolveItem to throw a ResolverValidationError, but it resolved.');
}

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
  properties: [
    {
      pid: 'P23',
      datatype: 'wikibase-item',
      labels: { en: 'parent organization' },
      cardinality: { min: 0, max: null },
      allowInlineCreation: true,
      inlineSchema: 'organization',
    },
  ],
};

const personSchema: ItemSchema = {
  id: 'person',
  label: 'Person',
  description: 'A person.',
  labelLanguages: ['en'],
  instanceOf: ['Q5'],
  properties: [
    {
      pid: 'P18',
      datatype: 'wikibase-item',
      labels: { en: 'employer' },
      cardinality: { min: 0, max: null },
      allowInlineCreation: true,
      inlineSchema: 'organization',
    },
    {
      pid: 'P20',
      datatype: 'wikibase-item',
      labels: { en: 'funder' },
      cardinality: { min: 0, max: null },
    },
    {
      pid: 'P26',
      datatype: 'wikibase-item',
      labels: { en: 'required escort' },
      cardinality: { min: 1, max: 1 },
    },
  ],
};

type FakeWikibaseOverrides = Partial<Pick<WikibaseApiClient, 'getPropertyMetadata' | 'searchEntities' | 'createItem'>>;

function fakeWikibase(overrides: FakeWikibaseOverrides = {}): WikibaseApiClient {
  const base = {
    getPropertyMetadata: vi.fn(async (pid: string, ..._rest: unknown[]): Promise<PropertyMetadata> => ({ pid })),
    searchEntities: vi.fn(async (..._args: unknown[]): Promise<SearchHit[]> => []),
    createItem: vi.fn(async (..._args: unknown[]): Promise<CreatedItem> => ({ id: 'Q999' })),
  };
  return { ...base, ...overrides } as unknown as WikibaseApiClient;
}

function fakeAuth(): WikibaseAuthenticator {
  return { fetch: vi.fn(), describe: () => 'fake' };
}

let deps: ResolverDeps;

beforeEach(() => {
  deps = { schemas: fakeRegistry([organizationSchema, personSchema]), wikibase: fakeWikibase() };
});

describe('resolveItem — validation', () => {
  it('rejects an unknown schema id', async () => {
    await expect(resolveItem(deps, { schemaId: 'nope', payload: { labels: { en: 'X' } } })).rejects.toThrow(
      ResolverValidationError,
    );
  });

  it('requires at least one label', async () => {
    const err = await expectValidationError(deps, { schemaId: 'organization', payload: { labels: {} } });
    expect(err.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.labels' })]));
  });

  it('enforces minimum cardinality', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: { labels: { en: 'Jane' }, properties: {} },
    });
    expect(err.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.properties.P26' })]));
  });

  it('rejects an unknown property pid', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'organization',
      payload: { labels: { en: 'X' }, properties: { P999: ['Q1'] } },
    });
    expect(err.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.properties.P999' })]));
  });

  it('detects cycles created via nested $id/$ref back-references', async () => {
    await expect(
      resolveItem(deps, {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane' },
          properties: {
            P26: ['Q1'],
            P18: [
              {
                create: {
                  $id: 'orgA',
                  schema: 'organization',
                  labels: { en: 'Org A' },
                  properties: {
                    P23: [
                      {
                        create: {
                          $id: 'orgB',
                          schema: 'organization',
                          labels: { en: 'Org B' },
                          properties: { P23: [{ $ref: 'orgA' }] },
                        },
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
      }),
    ).rejects.toThrow(ResolverValidationError);
  });

  it('rejects an unresolved $ref', async () => {
    await expect(
      resolveItem(deps, {
        schemaId: 'person',
        payload: { labels: { en: 'Jane' }, properties: { P26: ['Q1'], P20: [{ $ref: 'missing' }] } },
      }),
    ).rejects.toThrow(ResolverValidationError);
  });
});

describe('resolveItem — dry run', () => {
  it('fully validates and returns a preview without calling the Wikibase client', async () => {
    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ create: { $id: 'org1', labels: { en: 'Bedford Institute of Oceanography' } } }],
            P20: [{ $ref: 'org1' }],
          },
        },
      },
      { dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    expect(result.created).toEqual([]);
    expect(result.nodes.map((n) => n.schemaId)).toEqual(['organization', 'person']);
    expect(result.summary).toContain('Bedford Institute of Oceanography');
    expect(deps.wikibase.createItem).not.toHaveBeenCalled();
    expect(deps.wikibase.getPropertyMetadata).not.toHaveBeenCalled();
    expect(deps.wikibase.searchEntities).not.toHaveBeenCalled();
  });
});

describe('resolveItem — plain creation', () => {
  it('creates a root item with no inline dependencies, including the synthesized instance-of claim', async () => {
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    deps.wikibase = fakeWikibase({ createItem });

    const result = await resolveItem(
      deps,
      { schemaId: 'person', payload: { labels: { en: 'Jane Doe' }, properties: { P26: ['Q1'] } } },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.root).toBe('Q42');
    expect(result.created).toEqual([{ nodeId: '$root', qid: 'Q42', labels: { en: 'Jane Doe' } }]);
    expect(createItem).toHaveBeenCalledTimes(1);

    const [payload] = createItem.mock.calls[0] as [{ labels: unknown; claims: Record<string, unknown> }];
    expect(payload.labels).toEqual({ en: 'Jane Doe' });
    expect(payload.claims.P10).toEqual([
      { mainsnak: { snaktype: 'value', property: 'P10', datavalue: { type: 'wikibase-entityid', value: { id: 'Q5' } } }, type: 'statement', rank: 'normal' },
    ]);
  });
});

describe('resolveItem — inline creation dependency ordering', () => {
  it('creates the inline sub-item before the item that references it', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q-org' })
      .mockResolvedValueOnce({ id: 'Q-person' });
    deps.wikibase = fakeWikibase({ createItem });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ create: { labels: { en: 'Bedford Institute of Oceanography' } } }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error).toBeUndefined();
    expect(result.root).toBe('Q-person');
    expect(result.created.map((c) => c.qid)).toEqual(['Q-org', 'Q-person']);

    expect(createItem).toHaveBeenCalledTimes(2);
    const [orgPayload] = createItem.mock.calls[0];
    expect(orgPayload.labels).toEqual({ en: 'Bedford Institute of Oceanography' });

    const [personPayload] = createItem.mock.calls[1];
    expect(personPayload.claims.P18).toEqual([
      { mainsnak: { snaktype: 'value', property: 'P18', datavalue: { type: 'wikibase-entityid', value: { id: 'Q-org' } } }, type: 'statement', rank: 'normal' },
    ]);
  });
});

describe('resolveItem — shared $ref reuse', () => {
  it('creates a shared inline item once and substitutes its QID at every $ref site', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q-org' })
      .mockResolvedValueOnce({ id: 'Q-person' });
    deps.wikibase = fakeWikibase({ createItem });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ create: { $id: 'org1', labels: { en: 'Bedford Institute of Oceanography' } } }],
            P20: [{ $ref: 'org1' }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error).toBeUndefined();
    expect(createItem).toHaveBeenCalledTimes(2); // the shared org is only created once
    const [personPayload] = createItem.mock.calls[1];
    expect(personPayload.claims.P18[0].mainsnak.datavalue.value.id).toBe('Q-org');
    expect(personPayload.claims.P20[0].mainsnak.datavalue.value.id).toBe('Q-org');
  });
});

describe('resolveItem — partial failure reporting', () => {
  it('reports everything created so far when a later creation fails', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q-org' })
      .mockRejectedValueOnce(new Error('wiki is down'));
    deps.wikibase = fakeWikibase({ createItem });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ create: { labels: { en: 'Bedford Institute of Oceanography' } } }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.root).toBeUndefined();
    expect(result.created).toEqual([{ nodeId: expect.any(String), qid: 'Q-org', labels: { en: 'Bedford Institute of Oceanography' } }]);
    expect(result.error?.message).toContain('wiki is down');
  });

  it('reports a failure from the live property-datatype check before creating anything for that node', async () => {
    const getPropertyMetadata = vi.fn(async (pid: string) => (pid === 'P26' ? { pid, datatype: 'string' } : { pid }));
    const createItem = vi.fn();
    deps.wikibase = fakeWikibase({ getPropertyMetadata, createItem });

    const result = await resolveItem(
      deps,
      { schemaId: 'person', payload: { labels: { en: 'Jane Doe' }, properties: { P26: ['Q1'] } } },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error?.message).toMatch(/P26/);
    expect(createItem).not.toHaveBeenCalled();
    expect(result.created).toEqual([]);
  });

  it('resolves a { label } value via search, requiring exactly one match', async () => {
    const searchEntities = vi.fn(async (..._args: unknown[]) => [{ id: 'Q-bell', label: 'Alexander Graham Bell' }]);
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q-person' }));
    deps.wikibase = fakeWikibase({ searchEntities, createItem });

    const result = await resolveItem(
      deps,
      { schemaId: 'person', payload: { labels: { en: 'Jane' }, properties: { P26: [{ label: 'Alexander Graham Bell' }] } } },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error).toBeUndefined();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [payload] = createItem.mock.calls[0] as any[];
    expect(payload.claims.P26[0].mainsnak.datavalue.value.id).toBe('Q-bell');
  });

  it('fails when a { label } search is ambiguous', async () => {
    const searchEntities = vi.fn(async () => [
      { id: 'Q1', label: 'Jordan' },
      { id: 'Q2', label: 'Jordan' },
    ]);
    deps.wikibase = fakeWikibase({ searchEntities });

    const result = await resolveItem(
      deps,
      { schemaId: 'person', payload: { labels: { en: 'Jane' }, properties: { P26: [{ label: 'Jordan' }] } } },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error?.message).toMatch(/Jordan/);
  });
});
