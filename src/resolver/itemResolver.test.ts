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

import { ResolverValidationError, resolveItem, ROOT_NODE_ID, type ResolveItemInput, type ResolverDeps } from './itemResolver';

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
  label: { en: 'Organization' },
  description: { en: 'An organization.' },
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
  label: { en: 'Person' },
  description: { en: 'A person.' },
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
      qualifiers: [
        { pid: 'P27', datatype: 'string', labels: { en: 'job title' }, cardinality: { min: 0, max: 1 } },
        { pid: 'P28', datatype: 'wikibase-item', labels: { en: 'department' }, cardinality: { min: 0, max: null } },
      ],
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
    {
      pid: 'P30',
      datatype: 'string',
      labels: { en: 'note' },
      cardinality: { min: 0, max: null },
    },
    {
      pid: 'P31',
      datatype: 'string',
      labels: { en: 'alias note' },
      cardinality: { min: 0, max: null },
    },
  ],
};

/** Declares "part of" (P33) implying a reciprocal "has part" (P46) on the target, mirroring the bundled song schema's example. */
const albumSchema: ItemSchema = {
  id: 'album',
  label: { en: 'Album' },
  description: { en: 'An album-like item, used to exercise impliedStatements.' },
  labelLanguages: ['en'],
  instanceOf: ['Q60'],
  properties: [
    {
      pid: 'P33',
      datatype: 'wikibase-item',
      labels: { en: 'part of' },
      cardinality: { min: 0, max: 1 },
      allowInlineCreation: true,
      inlineSchema: 'album',
    },
    {
      pid: 'P50',
      datatype: 'wikibase-item',
      labels: { en: 'related work' },
      cardinality: { min: 0, max: null },
      allowInlineCreation: true,
      inlineSchema: 'album',
    },
  ],
  impliedStatements: [{ pid: 'P46', subjectRef: 'P33', valueRef: '$self' }],
};

type FakeWikibaseOverrides = Partial<Pick<WikibaseApiClient, 'getPropertyMetadata' | 'searchEntities' | 'createItem' | 'addClaims'>>;

function fakeWikibase(overrides: FakeWikibaseOverrides = {}): WikibaseApiClient {
  const base = {
    getPropertyMetadata: vi.fn(async (pid: string, ..._rest: unknown[]): Promise<PropertyMetadata> => ({ pid })),
    searchEntities: vi.fn(async (..._args: unknown[]): Promise<SearchHit[]> => []),
    createItem: vi.fn(async (..._args: unknown[]): Promise<CreatedItem> => ({ id: 'Q999' })),
    addClaims: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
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

describe('resolveItem — qualifiers', () => {
  it('attaches qualifiers and qualifiers-order to the claim when a value carries them', async () => {
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    deps.wikibase = fakeWikibase({ createItem });

    await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ value: 'Q100', qualifiers: { P27: ['Senior Engineer'] } }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    const [payload] = createItem.mock.calls[0] as [{ claims: Record<string, unknown[]> }];
    expect(payload.claims.P18).toEqual([
      {
        mainsnak: { snaktype: 'value', property: 'P18', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
        type: 'statement',
        rank: 'normal',
        qualifiers: { P27: [{ snaktype: 'value', property: 'P27', datavalue: { type: 'string', value: 'Senior Engineer' } }] },
        'qualifiers-order': ['P27'],
      },
    ]);
  });

  it('resolves a qualifier { label } search value just like a top-level value', async () => {
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    const searchEntities = vi.fn(async (..._args: unknown[]) => [{ id: 'Q-eng', label: 'Engineering' }]);
    deps.wikibase = fakeWikibase({ createItem, searchEntities });

    await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ value: 'Q100', qualifiers: { P28: [{ label: 'Engineering' }] } }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    const [payload] = createItem.mock.calls[0] as [{ claims: Record<string, unknown[]> }];
    const claim = payload.claims.P18[0] as { qualifiers: Record<string, Array<{ datavalue: { value: { id: string } } }>> };
    expect(claim.qualifiers.P28[0].datavalue.value.id).toBe('Q-eng');
  });

  it('treats a value with an empty qualifiers object like a bare value (no qualifiers key on the claim)', async () => {
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    deps.wikibase = fakeWikibase({ createItem });

    await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: { labels: { en: 'Jane Doe' }, properties: { P26: ['Q1'], P18: [{ value: 'Q100', qualifiers: {} }] } },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    const [payload] = createItem.mock.calls[0] as [{ claims: Record<string, unknown[]> }];
    expect(payload.claims.P18[0]).not.toHaveProperty('qualifiers');
    expect(payload.claims.P18[0]).not.toHaveProperty('qualifiers-order');
  });

  it('rejects a qualifier PID that is not declared for the property', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: { labels: { en: 'Jane Doe' }, properties: { P26: ['Q1'], P18: [{ value: 'Q100', qualifiers: { P999: ['x'] } }] } },
    });
    expect(err.fields.some((f) => f.path.includes('qualifiers.P999') && f.message.includes('not a declared qualifier'))).toBe(true);
  });

  it('enforces qualifier cardinality.max', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      // P27 (job title) has cardinality { min: 0, max: 1 }.
      payload: {
        labels: { en: 'Jane Doe' },
        properties: { P26: ['Q1'], P18: [{ value: 'Q100', qualifiers: { P27: ['Engineer', 'Manager'] } }] },
      },
    });
    expect(err.fields.some((f) => f.message.includes('Expected at most 1 qualifier value'))).toBe(true);
  });

  it('rejects inline item creation for a qualifier value (blocked at the parser: QualifierSpec has no allowInlineCreation)', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: {
        labels: { en: 'Jane Doe' },
        properties: {
          P26: ['Q1'],
          P18: [{ value: 'Q100', qualifiers: { P28: [{ create: { schema: 'organization', labels: { en: 'New Dept' } } }] } }],
        },
      },
    });
    expect(err.fields.some((f) => f.message.includes('Inline item creation is not permitted'))).toBe(true);
  });

  it('rejects a "$ref" for a qualifier value', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: {
        labels: { en: 'Jane Doe' },
        properties: { P26: ['Q1'], P18: [{ value: 'Q100', qualifiers: { P28: [{ $ref: 'org1' }] } }] },
      },
    });
    expect(err.fields.some((f) => f.message.includes('not supported for qualifier values'))).toBe(true);
  });

  it('rejects a qualifiers wrapper missing "value"', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: { labels: { en: 'Jane Doe' }, properties: { P26: ['Q1'], P18: [{ qualifiers: { P27: ['Engineer'] } }] } },
    });
    expect(err.fields.some((f) => f.message.includes('must also include "value"'))).toBe(true);
  });

  it('surfaces a pending { label } qualifier search in dry-run preview, without resolving it', async () => {
    const searchEntities = vi.fn(async (..._args: unknown[]) => [{ id: 'Q-eng', label: 'Engineering' }]);
    deps.wikibase = fakeWikibase({ searchEntities });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: { P26: ['Q1'], P18: [{ value: 'Q100', qualifiers: { P28: [{ label: 'Engineering' }] } }] },
        },
      },
      { dryRun: true },
    );

    expect(result.nodes[0].pendingLabelSearches).toContain('Engineering');
    expect(searchEntities).not.toHaveBeenCalled();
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

describe('resolveItem — generic $id/$ref (any datatype, not just wikibase-item)', () => {
  it('reuses a plain string value tagged with $id, via $ref on a different property', async () => {
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    deps.wikibase = fakeWikibase({ createItem });

    await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P30: [{ $id: 'note1', value: 'hello world' }],
            P31: [{ $ref: 'note1' }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    const [payload] = createItem.mock.calls[0] as [{ claims: Record<string, unknown[]> }];
    expect(payload.claims.P30[0]).toEqual({
      mainsnak: { snaktype: 'value', property: 'P30', datavalue: { type: 'string', value: 'hello world' } },
      type: 'statement',
      rank: 'normal',
    });
    expect(payload.claims.P31[0]).toEqual({
      mainsnak: { snaktype: 'value', property: 'P31', datavalue: { type: 'string', value: 'hello world' } },
      type: 'statement',
      rank: 'normal',
    });
  });

  it('reuses a { label }-resolved value via $ref, resolving to the same QID, and only searches once', async () => {
    const searchEntities = vi.fn(async (..._args: unknown[]) => [{ id: 'Q-boi', label: 'Bedford Institute' }]);
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    deps.wikibase = fakeWikibase({ searchEntities, createItem });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ $id: 'emp1', value: { label: 'Bedford Institute' } }],
            P20: [{ $ref: 'emp1' }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error).toBeUndefined();
    expect(searchEntities).toHaveBeenCalledTimes(1); // resolved once, reused via $ref, not searched again
    const [payload] = createItem.mock.calls[0] as [{ claims: Record<string, Array<{ mainsnak: { datavalue: { value: { id: string } } } }>> }];
    expect(payload.claims.P18[0].mainsnak.datavalue.value.id).toBe('Q-boi');
    expect(payload.claims.P20[0].mainsnak.datavalue.value.id).toBe('Q-boi');
  });

  it('does not attempt a $ref to a pending { label } value during dry-run preview', async () => {
    const searchEntities = vi.fn(async (..._args: unknown[]) => [{ id: 'Q-boi', label: 'Bedford Institute' }]);
    deps.wikibase = fakeWikibase({ searchEntities });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ $id: 'emp1', value: { label: 'Bedford Institute' } }],
            P20: [{ $ref: 'emp1' }],
          },
        },
      },
      { dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    expect(searchEntities).not.toHaveBeenCalled();
    expect(result.nodes[0].pendingLabelSearches).toContain('Bedford Institute');
  });

  it('reuses an inline-created sub-item via $ref from a sibling node (not the node that created it)', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q-shared' })
      .mockResolvedValueOnce({ id: 'Q-orgA' })
      .mockResolvedValueOnce({ id: 'Q-orgB' })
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
            P18: [
              {
                create: {
                  schema: 'organization',
                  labels: { en: 'Org A' },
                  properties: { P23: [{ create: { $id: 'orgShared', labels: { en: 'Shared Org' } } }] },
                },
              },
              {
                // Org B never creates orgShared itself — it only $refs the
                // copy Org A (a *different* node) created.
                create: {
                  schema: 'organization',
                  labels: { en: 'Org B' },
                  properties: { P23: [{ $ref: 'orgShared' }] },
                },
              },
            ],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error).toBeUndefined();
    expect(createItem).toHaveBeenCalledTimes(4); // orgShared created once, then Org A, Org B, person

    const orgAPayload = createItem.mock.calls[1][0] as { claims: Record<string, unknown[]> };
    const orgBPayload = createItem.mock.calls[2][0] as { claims: Record<string, unknown[]> };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((orgAPayload.claims.P23[0] as any).mainsnak.datavalue.value.id).toBe('Q-shared');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((orgBPayload.claims.P23[0] as any).mainsnak.datavalue.value.id).toBe('Q-shared');
  });

  it('rejects a $ref to a $id that does not exist, with a clear field error', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: { labels: { en: 'Jane' }, properties: { P26: ['Q1'], P30: [{ $ref: 'nope' }] } },
    });
    expect(err.fields.some((f) => f.message.includes('Unresolved "$ref"') && f.message.includes('nope'))).toBe(true);
  });

  it('accepts a value combining $id, value, and qualifiers in one wrapper, and lets a bare $ref reuse just the value (not the qualifiers)', async () => {
    const createItem = vi.fn(async (..._args: unknown[]) => ({ id: 'Q42' }));
    deps.wikibase = fakeWikibase({ createItem });

    await resolveItem(
      deps,
      {
        schemaId: 'person',
        payload: {
          labels: { en: 'Jane Doe' },
          properties: {
            P26: ['Q1'],
            P18: [{ $id: 'empX', value: 'Q100', qualifiers: { P27: ['Lead'] } }],
            P20: [{ $ref: 'empX' }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    const [payload] = createItem.mock.calls[0] as [{ claims: Record<string, unknown[]> }];
    expect(payload.claims.P18[0]).toEqual({
      mainsnak: { snaktype: 'value', property: 'P18', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
      type: 'statement',
      rank: 'normal',
      qualifiers: { P27: [{ snaktype: 'value', property: 'P27', datavalue: { type: 'string', value: 'Lead' } }] },
      'qualifiers-order': ['P27'],
    });
    expect(payload.claims.P20[0]).toEqual({
      mainsnak: { snaktype: 'value', property: 'P20', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
      type: 'statement',
      rank: 'normal',
    });
  });

  it('rejects "$ref" combined with "value" or "$id" on the same entry', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: { labels: { en: 'Jane' }, properties: { P26: ['Q1'], P30: [{ $ref: 'x', value: 'y' }] } },
    });
    expect(err.fields.some((f) => f.message.includes('cannot be combined'))).toBe(true);
  });

  it('rejects a duplicate $id pointing at two different values', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'person',
      payload: {
        labels: { en: 'Jane' },
        properties: { P26: ['Q1'], P30: [{ $id: 'dup', value: 'a' }], P31: [{ $id: 'dup', value: 'b' }] },
      },
    });
    expect(err.fields.some((f) => f.message.includes('Duplicate "$id"'))).toBe(true);
  });
});

describe('resolveItem — implied statements', () => {
  beforeEach(() => {
    deps.schemas = fakeRegistry([organizationSchema, personSchema, albumSchema]);
  });

  it('applies a reciprocal statement between two same-tree items linked via inline {create}', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q200' }) // the inline-created "part of" target, created first (leaf)
      .mockResolvedValueOnce({ id: 'Q100' }); // the root
    const addClaims = vi.fn(async () => undefined);
    deps.wikibase = fakeWikibase({ createItem, addClaims });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'album',
        payload: { labels: { en: 'Side B' }, properties: { P33: [{ create: { labels: { en: 'Greatest Hits' } } }] } },
      },
      { dryRun: false, auth: fakeAuth(), summary: 'via atlanticcommons-importer' },
    );

    expect(result.root).toBe('Q100');
    expect(result.error).toBeUndefined();
    expect(result.impliedStatementErrors).toBeUndefined();
    expect(addClaims).toHaveBeenCalledTimes(1);
    expect(addClaims).toHaveBeenCalledWith(
      'Q200',
      {
        P46: [
          {
            mainsnak: { snaktype: 'value', property: 'P46', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
            type: 'statement',
            rank: 'normal',
          },
        ],
      },
      expect.anything(),
      'via atlanticcommons-importer',
    );
  });

  it('applies a reciprocal statement between two same-tree items linked via $id/$ref', async () => {
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({ id: 'Q300' }) // the $id'd "related work" node, created first (leaf)
      .mockResolvedValueOnce({ id: 'Q100' }); // the root
    const addClaims = vi.fn(async () => undefined);
    deps.wikibase = fakeWikibase({ createItem, addClaims });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'album',
        payload: {
          labels: { en: 'Side B' },
          properties: {
            P50: [{ create: { $id: 'other1', labels: { en: 'Related Album' } } }],
            P33: [{ $ref: 'other1' }],
          },
        },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.root).toBe('Q100');
    expect(addClaims).toHaveBeenCalledTimes(1);
    expect(addClaims).toHaveBeenCalledWith('Q300', expect.objectContaining({ P46: expect.any(Array) }), expect.anything(), undefined);
  });

  it('still writes the reciprocal statement onto a subjectRef target that is a pre-existing item referenced by bare QID', async () => {
    const createItem = vi.fn(async () => ({ id: 'Q100' }));
    const addClaims = vi.fn(async () => undefined);
    deps.wikibase = fakeWikibase({ createItem, addClaims });

    const result = await resolveItem(
      deps,
      { schemaId: 'album', payload: { labels: { en: 'Side B' }, properties: { P33: ['Q555'] } } },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.root).toBe('Q100');
    expect(addClaims).toHaveBeenCalledWith(
      'Q555',
      {
        P46: [
          {
            mainsnak: { snaktype: 'value', property: 'P46', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
            type: 'statement',
            rank: 'normal',
          },
        ],
      },
      expect.anything(),
      undefined,
    );
    expect(result.impliedStatementErrors).toBeUndefined();
  });

  it('reports an implied-statement write failure non-fatally, without affecting the main creation result', async () => {
    const createItem = vi.fn().mockResolvedValueOnce({ id: 'Q200' }).mockResolvedValueOnce({ id: 'Q100' });
    const addClaims = vi.fn(async () => {
      throw new Error('wiki unreachable');
    });
    deps.wikibase = fakeWikibase({ createItem, addClaims });

    const result = await resolveItem(
      deps,
      {
        schemaId: 'album',
        payload: { labels: { en: 'Side B' }, properties: { P33: [{ create: { labels: { en: 'Greatest Hits' } } }] } },
      },
      { dryRun: false, auth: fakeAuth() },
    );

    expect(result.error).toBeUndefined();
    expect(result.root).toBe('Q100');
    expect(result.created).toHaveLength(2);
    expect(result.impliedStatementErrors).toEqual([{ pid: 'P46', subjectQid: 'Q200', message: 'wiki unreachable' }]);
  });

  it('describes the implied statement in preview, and makes no Wikibase calls during dry-run', async () => {
    const result = await resolveItem(
      deps,
      {
        schemaId: 'album',
        payload: { labels: { en: 'Side B' }, properties: { P33: [{ create: { labels: { en: 'Greatest Hits' } } }] } },
      },
      { dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    // Subject is P33's target (the inline-created album, not $root) — $self is the value.
    const rootPreview = result.nodes.find((n) => n.nodeId === ROOT_NODE_ID);
    expect(rootPreview?.impliedStatements).toEqual([]);
    const albumPreview = result.nodes.find((n) => n.nodeId !== ROOT_NODE_ID);
    expect(albumPreview?.impliedStatements).toEqual([{ pid: 'P46', valueNodeId: ROOT_NODE_ID }]);
    expect(deps.wikibase.createItem).not.toHaveBeenCalled();
    expect(deps.wikibase.addClaims).not.toHaveBeenCalled();
  });

  it('describes the implied statement in preview when subjectRef names a pre-existing item', async () => {
    const result = await resolveItem(
      deps,
      { schemaId: 'album', payload: { labels: { en: 'Side B' }, properties: { P33: ['Q555'] } } },
      { dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    expect(result.impliedStatementsOnExistingItems).toEqual([{ qid: 'Q555', pid: 'P46', valueNodeId: ROOT_NODE_ID }]);
    expect(result.nodes.every((n) => n.impliedStatements.length === 0)).toBe(true);
  });
});

/**
 * A required property on the inline-created child can be covered by the
 * parent's own impliedStatements — the implied-statements pass runs only
 * after creation already succeeded, so it can never itself satisfy a
 * cardinality.min check performed up front; this waiver exists so a
 * required-but-implied property doesn't make inline creation through that
 * exact path impossible (docs/schema-format.md "Implied statements").
 */
describe('resolveItem — cardinality waiver for an implied-covered inline-created property', () => {
  const venueSchema: ItemSchema = {
    id: 'venue',
    label: { en: 'Venue' },
    description: { en: 'A venue.' },
    labelLanguages: ['en'],
    instanceOf: ['Q70'],
    properties: [
      { pid: 'P60', datatype: 'wikibase-item', labels: { en: 'hosted by' }, cardinality: { min: 1, max: 1 } },
      { pid: 'P64', datatype: 'string', labels: { en: 'opened' }, cardinality: { min: 1, max: 1 } },
    ],
  };

  const eventSchema: ItemSchema = {
    id: 'event',
    label: { en: 'Event' },
    description: { en: 'An event, used to exercise the cardinality waiver.' },
    labelLanguages: ['en'],
    instanceOf: ['Q71'],
    properties: [
      {
        pid: 'P62',
        datatype: 'wikibase-item',
        labels: { en: 'held at' },
        cardinality: { min: 0, max: 1 },
        allowInlineCreation: true,
        inlineSchema: 'venue',
      },
    ],
    impliedStatements: [{ pid: 'P60', subjectRef: 'P62', valueRef: '$self' }],
  };

  beforeEach(() => {
    deps.schemas = fakeRegistry([eventSchema, venueSchema]);
  });

  it('does not require a value for a required property the parent implies onto the inline-created child', async () => {
    const result = await resolveItem(
      deps,
      {
        schemaId: 'event',
        payload: {
          labels: { en: 'Concert' },
          // P60 ("hosted by") omitted — covered by event's own
          // impliedStatements (subjectRef: P62, same as this property).
          properties: { P62: [{ create: { labels: { en: 'The Venue' }, properties: { P64: ['1995'] } } }] },
        },
      },
      { dryRun: true },
    );

    expect(result.dryRun).toBe(true);
    expect(result.nodes.map((n) => n.schemaId)).toEqual(['venue', 'event']);
  });

  it('still enforces cardinality.min for a required property the parent does not imply onto it', async () => {
    const err = await expectValidationError(deps, {
      schemaId: 'event',
      payload: {
        labels: { en: 'Concert' },
        // P60 omitted (waived, fine) but P64 ("opened") is also required
        // and nothing implies it — the waiver is scoped to exactly the
        // implied pid, not "skip all validation for this child".
        properties: { P62: [{ create: { labels: { en: 'The Venue' } } }] },
      },
    });
    expect(err.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.properties.P62[0].properties.P64' })]));
  });

  it('still requires a value when the inline-created child is reached through a property the parent does not imply onto', async () => {
    const otherEventSchema: ItemSchema = {
      ...eventSchema,
      id: 'other-event',
      properties: [{ ...eventSchema.properties[0], pid: 'P63' }], // same shape, different pid — not the implied subjectRef
      impliedStatements: [{ pid: 'P60', subjectRef: 'P62', valueRef: '$self' }], // still only covers P62, not P63
    };
    deps.schemas = fakeRegistry([otherEventSchema, venueSchema]);

    const err = await expectValidationError(deps, {
      schemaId: 'other-event',
      payload: { labels: { en: 'Concert' }, properties: { P63: [{ create: { labels: { en: 'The Venue' } } }] } },
    });
    expect(err.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: '$.properties.P63[0].properties.P60' })]));
  });
});
