import { describe, expect, it, vi } from 'vitest';
import type { ItemSchema } from '../schema/schemaTypes';
import type { SchemaRegistry } from '../schema/loadSchemas';
import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';
import type { BuildContext, PendingNode } from './itemResolver';
import { applyImpliedStatements, planImpliedStatementsPreview } from './impliedStatements';

function fakeRegistry(schemas: ItemSchema[]): SchemaRegistry {
  const map = new Map(schemas.map((s) => [s.id, s]));
  return { get: (id: string) => map.get(id), list: () => Array.from(map.values()) } as unknown as SchemaRegistry;
}

const widgetSchema: ItemSchema = {
  id: 'widget',
  label: 'Widget',
  description: 'A widget.',
  labelLanguages: ['en'],
  instanceOf: ['Q1'],
  properties: [
    {
      pid: 'P33',
      datatype: 'wikibase-item',
      labels: { en: 'part of' },
      cardinality: { min: 0, max: 1 },
      allowInlineCreation: true,
      inlineSchema: 'widget',
      impliedStatements: [{ pid: 'P46' }],
    },
    {
      pid: 'P26',
      datatype: 'wikibase-item',
      labels: { en: 'performer' },
      cardinality: { min: 0, max: 1 },
    },
  ],
};

function makeNode(partial: Partial<PendingNode> & { nodeId: string }): PendingNode {
  return {
    schemaId: 'widget',
    labels: { en: partial.nodeId },
    claims: {},
    dependsOn: new Set(),
    ...partial,
  };
}

function makeCtx(
  nodes: PendingNode[],
  idIndex: Map<string, { kind: 'node'; nodeId: string }> = new Map(),
): BuildContext {
  return {
    schemas: fakeRegistry([widgetSchema]),
    nodes: new Map(nodes.map((n) => [n.nodeId, n])),
    idIndex,
    fieldErrors: [],
    nextAutoId: () => 'unused',
  };
}

function fakeAuth(): WikibaseAuthenticator {
  return { fetch: vi.fn(), describe: () => 'fake-auth' };
}

describe('planImpliedStatementsPreview', () => {
  it('describes a childRef (inline-created) target, keyed by the source node', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'childRef', nodeId: 'album1' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('$root')).toEqual([{ pid: 'P46', targetNodeId: 'album1' }]);
    expect(plan.get('album1')).toBeUndefined();
  });

  it('describes a $ref target by resolving it through idIndex', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'ref', refId: 'album1', path: '$.properties.P33[0]' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album], new Map([['album1', { kind: 'node' as const, nodeId: 'album1' }]]));

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('$root')).toEqual([{ pid: 'P46', targetNodeId: 'album1' }]);
  });

  it('does not describe a bare resolved QID value (ambiguous pre-existing-vs-tree distinction before creation)', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }] },
    });
    const ctx = makeCtx([root]);

    expect(planImpliedStatementsPreview(ctx).size).toBe(0);
  });

  it('ignores a property with no declared impliedStatements', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P26: [{ kind: 'childRef', nodeId: 'performer1' }] },
    });
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx = makeCtx([root, performer]);

    expect(planImpliedStatementsPreview(ctx).size).toBe(0);
  });
});

describe('applyImpliedStatements', () => {
  it('adds the reciprocal statement on a childRef (inline-created) target', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'childRef', nodeId: 'album1' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);
    const qidByNode = new Map([['$root', 'Q100'], ['album1', 'Q200']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase, 'via atlanticcommons-importer');

    expect(errors).toEqual([]);
    expect(addClaims).toHaveBeenCalledTimes(1);
    const [targetQid, claims, , summary] = addClaims.mock.calls[0];
    expect(targetQid).toBe('Q200');
    expect(summary).toBe('via atlanticcommons-importer');
    expect(claims).toEqual({
      P46: [
        {
          mainsnak: { snaktype: 'value', property: 'P46', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
          type: 'statement',
          rank: 'normal',
        },
      ],
    });
  });

  it('adds the reciprocal statement on a $ref target resolved through idIndex', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'ref', refId: 'album1', path: '$.properties.P33[0]' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album], new Map([['album1', { kind: 'node' as const, nodeId: 'album1' }]]));
    const qidByNode = new Map([['$root', 'Q100'], ['album1', 'Q200']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    expect(addClaims).toHaveBeenCalledWith('Q200', expect.objectContaining({ P46: expect.any(Array) }), expect.anything(), undefined);
  });

  it('applies when a bare resolved QID happens to equal another same-tree node\'s real QID', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q200' } } } }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);
    const qidByNode = new Map([['$root', 'Q100'], ['album1', 'Q200']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    expect(addClaims).toHaveBeenCalledWith('Q200', expect.anything(), expect.anything(), undefined);
  });

  it('skips a bare resolved QID that references a pre-existing item outside this tree', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }] },
    });
    const ctx = makeCtx([root]);
    const qidByNode = new Map([['$root', 'Q100']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    expect(addClaims).not.toHaveBeenCalled();
  });

  it('reports a write failure non-fatally instead of throwing', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'childRef', nodeId: 'album1' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);
    const qidByNode = new Map([['$root', 'Q100'], ['album1', 'Q200']]);

    const addClaims = vi.fn(async () => {
      throw new Error('wiki unreachable');
    });
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([{ pid: 'P46', targetQid: 'Q200', message: 'wiki unreachable' }]);
  });

  it('ignores a property with no declared impliedStatements', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P26: [{ kind: 'childRef', nodeId: 'performer1' }] },
    });
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx = makeCtx([root, performer]);
    const qidByNode = new Map([['$root', 'Q100'], ['performer1', 'Q300']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    expect(addClaims).not.toHaveBeenCalled();
  });
});
