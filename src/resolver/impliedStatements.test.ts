import { describe, expect, it, vi } from 'vitest';
import type { ItemSchema } from '../schema/schemaTypes';
import type { SchemaRegistry } from '../schema/loadSchemas';
import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';
import type { BuildContext, PendingNode } from './itemResolver';
import { applyImpliedStatements, planImpliedStatementsPreview, planImpliedStatementsPreviewOnExistingItems } from './impliedStatements';

function fakeRegistry(schemas: ItemSchema[]): SchemaRegistry {
  const map = new Map(schemas.map((s) => [s.id, s]));
  return { get: (id: string) => map.get(id), list: () => Array.from(map.values()) } as unknown as SchemaRegistry;
}

const widgetSchema: ItemSchema = {
  id: 'widget',
  label: { en: 'Widget' },
  description: { en: 'A widget.' },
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
      qualifiers: [{ pid: 'P34', datatype: 'string', labels: { en: 'series ordinal' }, cardinality: { min: 0, max: 1 } }],
    },
    {
      pid: 'P26',
      datatype: 'wikibase-item',
      labels: { en: 'performer' },
      cardinality: { min: 0, max: 1 },
      allowInlineCreation: true,
      inlineSchema: 'widget',
    },
  ],
  impliedStatements: [
    {
      pid: 'P46',
      subjectRef: 'P33',
      valueRef: '$self',
      qualifiers: [
        { pid: 'P50', valueRef: 'P26' },
        { pid: 'P34', valueRef: 'P33.P34' },
      ],
    },
  ],
};

/** A P33 childRef claim carrying its own P34 ("series ordinal") qualifier, for exercising the "P33.P34" copy-ref. */
function p33ClaimWithOrdinal(nodeId: string, ordinal: string): PendingNode['claims'] {
  return {
    P33: [
      {
        kind: 'childRef',
        nodeId,
        qualifiers: [
          {
            pid: 'P34',
            entries: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'string', value: ordinal } } }],
          },
        ],
      },
    ],
  };
}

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
  it('describes a childRef (inline-created) target, keyed by the subjectRef node', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'childRef', nodeId: 'album1' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('album1')).toEqual([{ pid: 'P46', valueNodeId: '$root' }]);
    expect(plan.get('$root')).toBeUndefined();
  });

  it('describes a $ref target by resolving it through idIndex', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'ref', refId: 'album1', path: '$.properties.P33[0]' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album], new Map([['album1', { kind: 'node' as const, nodeId: 'album1' }]]));

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('album1')).toEqual([{ pid: 'P46', valueNodeId: '$root' }]);
  });

  it('includes a qualifier resolved the same way, against the same node', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: {
        P33: [{ kind: 'childRef', nodeId: 'album1' }],
        P26: [{ kind: 'childRef', nodeId: 'performer1' }],
      },
    });
    const album = makeNode({ nodeId: 'album1' });
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx = makeCtx([root, album, performer]);

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('album1')).toEqual([
      { pid: 'P46', valueNodeId: '$root', qualifiers: [{ pid: 'P50', valueNodeId: 'performer1' }] },
    ]);
  });

  it('copies a qualifier\'s literal value via a "subjectRef.qualifierPid" ref', () => {
    const root = makeNode({ nodeId: '$root', claims: p33ClaimWithOrdinal('album1', '3') });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('album1')).toEqual([
      { pid: 'P46', valueNodeId: '$root', qualifiers: [{ pid: 'P34', copiedValue: '3' }] },
    ]);
  });

  it('describes a valueRef that resolves to a bare pre-existing QID as valueQid, not valueNodeId', () => {
    const schemaWithPlainValueRef: ItemSchema = {
      ...widgetSchema,
      impliedStatements: [{ pid: 'P46', subjectRef: 'P33', valueRef: 'P26' }],
    };
    const root = makeNode({
      nodeId: '$root',
      claims: {
        P33: [{ kind: 'childRef', nodeId: 'album1' }],
        P26: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q500' } } } }],
      },
    });
    const album = makeNode({ nodeId: 'album1' });
    const ctx: BuildContext = {
      schemas: fakeRegistry([schemaWithPlainValueRef]),
      nodes: new Map([['$root', root], ['album1', album]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };

    const plan = planImpliedStatementsPreview(ctx);
    expect(plan.get('album1')).toEqual([{ pid: 'P46', valueQid: 'Q500' }]);
  });

  it('omits the whole entry when subjectRef has no resolvable value', () => {
    const root = makeNode({ nodeId: '$root', claims: {} });
    const ctx = makeCtx([root]);

    expect(planImpliedStatementsPreview(ctx).size).toBe(0);
  });

  it('does not describe a bare resolved QID value (ambiguous pre-existing-vs-tree distinction before creation)', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }] },
    });
    const ctx = makeCtx([root]);

    expect(planImpliedStatementsPreview(ctx).size).toBe(0);
  });

  it('ignores a schema with no declared impliedStatements', () => {
    const otherSchema: ItemSchema = { ...widgetSchema, id: 'other', impliedStatements: undefined };
    const root: PendingNode = {
      schemaId: 'other',
      labels: { en: 'root' },
      claims: { P26: [{ kind: 'childRef', nodeId: 'performer1' }] },
      dependsOn: new Set(),
      nodeId: '$root',
    };
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx: BuildContext = {
      schemas: fakeRegistry([otherSchema]),
      nodes: new Map([['$root', root], ['performer1', performer]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };

    expect(planImpliedStatementsPreview(ctx).size).toBe(0);
  });
});

describe('planImpliedStatementsPreviewOnExistingItems', () => {
  it('describes a bare resolved QID subject, with its valueRef and qualifier resolved against the same node', () => {
    const root = makeNode({
      nodeId: '$root',
      claims: {
        P33: [
          {
            kind: 'resolved',
            parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } },
            qualifiers: [
              { pid: 'P34', entries: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'string', value: '3' } } }] },
            ],
          },
        ],
      },
    });
    const ctx = makeCtx([root]);

    const plan = planImpliedStatementsPreviewOnExistingItems(ctx);
    expect(plan).toEqual([{ qid: 'Q999', pid: 'P46', valueNodeId: '$root', qualifiers: [{ pid: 'P34', copiedValue: '3' }] }]);
  });

  it('describes a pre-existing subject AND a pre-existing value together', () => {
    const schemaWithPlainValueRef: ItemSchema = {
      ...widgetSchema,
      impliedStatements: [{ pid: 'P46', subjectRef: 'P33', valueRef: 'P26' }],
    };
    const root = makeNode({
      nodeId: '$root',
      claims: {
        P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }],
        P26: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q500' } } } }],
      },
    });
    const ctx: BuildContext = {
      schemas: fakeRegistry([schemaWithPlainValueRef]),
      nodes: new Map([['$root', root]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };

    const plan = planImpliedStatementsPreviewOnExistingItems(ctx);
    expect(plan).toEqual([{ qid: 'Q999', pid: 'P46', valueQid: 'Q500' }]);
  });

  it('does not describe a childRef/ref target (those are same-tree, handled by planImpliedStatementsPreview instead)', () => {
    const root = makeNode({ nodeId: '$root', claims: { P33: [{ kind: 'childRef', nodeId: 'album1' }] } });
    const album = makeNode({ nodeId: 'album1' });
    const ctx = makeCtx([root, album]);

    expect(planImpliedStatementsPreviewOnExistingItems(ctx)).toEqual([]);
  });

  it('omits the whole entry when valueRef has no resolvable value', () => {
    const schemaWithPlainValueRef: ItemSchema = {
      ...widgetSchema,
      impliedStatements: [{ pid: 'P46', subjectRef: 'P33', valueRef: 'P26' }],
    };
    const root: PendingNode = {
      schemaId: 'widget',
      labels: { en: 'root' },
      claims: { P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }] },
      dependsOn: new Set(),
      nodeId: '$root',
    };
    const ctx: BuildContext = {
      schemas: fakeRegistry([schemaWithPlainValueRef]),
      nodes: new Map([['$root', root]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };

    expect(planImpliedStatementsPreviewOnExistingItems(ctx)).toEqual([]);
  });
});

describe('applyImpliedStatements', () => {
  it('adds the reciprocal statement on a childRef (inline-created) subject, with a qualifier', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: {
        P33: [{ kind: 'childRef', nodeId: 'album1' }],
        P26: [{ kind: 'childRef', nodeId: 'performer1' }],
      },
    });
    const album = makeNode({ nodeId: 'album1' });
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx = makeCtx([root, album, performer]);
    const qidByNode = new Map([['$root', 'Q100'], ['album1', 'Q200'], ['performer1', 'Q300']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase, 'via atlanticcommons-importer');

    expect(errors).toEqual([]);
    expect(addClaims).toHaveBeenCalledTimes(1);
    const [subjectQid, claims, , summary] = addClaims.mock.calls[0];
    expect(subjectQid).toBe('Q200');
    expect(summary).toBe('via atlanticcommons-importer');
    expect(claims).toEqual({
      P46: [
        {
          mainsnak: { snaktype: 'value', property: 'P46', datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } },
          type: 'statement',
          rank: 'normal',
          qualifiers: {
            P50: [{ snaktype: 'value', property: 'P50', datavalue: { type: 'wikibase-entityid', value: { id: 'Q300' } } }],
          },
          'qualifiers-order': ['P50'],
        },
      ],
    });
  });

  it('copies a qualifier\'s literal value via a "subjectRef.qualifierPid" ref, alongside a plain-ref qualifier', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: { ...p33ClaimWithOrdinal('album1', '3'), P26: [{ kind: 'childRef', nodeId: 'performer1' }] },
    });
    const album = makeNode({ nodeId: 'album1' });
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx = makeCtx([root, album, performer]);
    const qidByNode = new Map([['$root', 'Q100'], ['album1', 'Q200'], ['performer1', 'Q300']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    const [, claims] = addClaims.mock.calls[0];
    expect(claims).toEqual({
      P46: [
        expect.objectContaining({
          qualifiers: {
            P50: [{ snaktype: 'value', property: 'P50', datavalue: { type: 'wikibase-entityid', value: { id: 'Q300' } } }],
            P34: [{ snaktype: 'value', property: 'P34', datavalue: { type: 'string', value: '3' } }],
          },
          'qualifiers-order': ['P50', 'P34'],
        }),
      ],
    });
  });

  it('adds the reciprocal statement on a $ref subject resolved through idIndex, without a qualifier if unresolved', async () => {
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
    expect(addClaims).toHaveBeenCalledWith(
      'Q200',
      { P46: [expect.objectContaining({ mainsnak: expect.anything() })] },
      expect.anything(),
      undefined,
    );
    const [, claims] = addClaims.mock.calls[0];
    expect((claims as Record<string, unknown[]>).P46[0]).not.toHaveProperty('qualifiers');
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

  it('writes onto a pre-existing item (subjectRef is only ever mutated, so same-tree-ness never restricts it)', async () => {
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
    expect(addClaims).toHaveBeenCalledWith('Q999', expect.objectContaining({ P46: expect.any(Array) }), expect.anything(), undefined);
  });

  it('copies a qualifier\'s literal value onto a statement written to a pre-existing subject', async () => {
    const root = makeNode({
      nodeId: '$root',
      claims: {
        P33: [
          {
            kind: 'resolved',
            parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } },
            qualifiers: [
              { pid: 'P34', entries: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'string', value: '5' } } }] },
            ],
          },
        ],
      },
    });
    const ctx = makeCtx([root]);
    const qidByNode = new Map([['$root', 'Q100']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    const [subjectQid, claims] = addClaims.mock.calls[0];
    expect(subjectQid).toBe('Q999');
    expect(claims).toEqual({
      P46: [
        expect.objectContaining({
          qualifiers: { P34: [{ snaktype: 'value', property: 'P34', datavalue: { type: 'string', value: '5' } }] },
          'qualifiers-order': ['P34'],
        }),
      ],
    });
  });

  it('writes a value from a pre-existing item too — valueRef is unrestricted just like subjectRef', async () => {
    const schemaWithPlainValueRef: ItemSchema = {
      ...widgetSchema,
      impliedStatements: [{ pid: 'P46', subjectRef: '$self', valueRef: 'P33' }],
    };
    const root: PendingNode = {
      schemaId: 'widget',
      labels: { en: 'root' },
      claims: { P33: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }] },
      dependsOn: new Set(),
      nodeId: '$root',
    };
    const ctx: BuildContext = {
      schemas: fakeRegistry([schemaWithPlainValueRef]),
      nodes: new Map([['$root', root]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };
    const qidByNode = new Map([['$root', 'Q100']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    expect(addClaims).toHaveBeenCalledWith(
      'Q100',
      { P46: [expect.objectContaining({ mainsnak: expect.objectContaining({ datavalue: { type: 'wikibase-entityid', value: { id: 'Q999' } } }) })] },
      expect.anything(),
      undefined,
    );
  });

  it('still restricts a qualifier\'s own plain valueRef to same-tree items only', async () => {
    const schemaWithPlainQualifierRef: ItemSchema = {
      ...widgetSchema,
      impliedStatements: [{ pid: 'P46', subjectRef: '$self', valueRef: '$self', qualifiers: [{ pid: 'P50', valueRef: 'P26' }] }],
    };
    const root: PendingNode = {
      schemaId: 'widget',
      labels: { en: 'root' },
      claims: { P26: [{ kind: 'resolved', parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: 'Q999' } } } }] },
      dependsOn: new Set(),
      nodeId: '$root',
    };
    const ctx: BuildContext = {
      schemas: fakeRegistry([schemaWithPlainQualifierRef]),
      nodes: new Map([['$root', root]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };
    const qidByNode = new Map([['$root', 'Q100']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    const [, claims] = addClaims.mock.calls[0];
    expect(claims).toEqual({
      P46: [
        expect.objectContaining({
          mainsnak: expect.objectContaining({ datavalue: { type: 'wikibase-entityid', value: { id: 'Q100' } } }),
        }),
      ],
    });
    expect((claims as Record<string, unknown[]>).P46[0]).not.toHaveProperty('qualifiers');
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

    expect(errors).toEqual([{ pid: 'P46', subjectQid: 'Q200', message: 'wiki unreachable' }]);
  });

  it('ignores a schema with no declared impliedStatements', async () => {
    const otherSchema: ItemSchema = { ...widgetSchema, id: 'other', impliedStatements: undefined };
    const root: PendingNode = {
      schemaId: 'other',
      labels: { en: 'root' },
      claims: { P26: [{ kind: 'childRef', nodeId: 'performer1' }] },
      dependsOn: new Set(),
      nodeId: '$root',
    };
    const performer = makeNode({ nodeId: 'performer1' });
    const ctx: BuildContext = {
      schemas: fakeRegistry([otherSchema]),
      nodes: new Map([['$root', root], ['performer1', performer]]),
      idIndex: new Map(),
      fieldErrors: [],
      nextAutoId: () => 'unused',
    };
    const qidByNode = new Map([['$root', 'Q100'], ['performer1', 'Q300']]);

    const addClaims = vi.fn(async (..._args: unknown[]): Promise<void> => undefined);
    const wikibase = { addClaims } as unknown as WikibaseApiClient;

    const errors = await applyImpliedStatements(ctx, qidByNode, fakeAuth(), wikibase);

    expect(errors).toEqual([]);
    expect(addClaims).not.toHaveBeenCalled();
  });
});
