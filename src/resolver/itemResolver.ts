import { config } from '../config';
import { getParser } from '../datatypes/registry';
import type { ParsedValue, SnakType } from '../datatypes/types';
import type { SchemaRegistry } from '../schema/loadSchemas';
import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';
import { CycleError, topologicalOrder } from './dependencyGraph';

export const ROOT_NODE_ID = '$root';
const MAX_DEPTH = 10;

export interface FieldError {
  path: string;
  message: string;
}

/** Thrown for shape/validation problems (DESIGN.md §8 error response shape). Never thrown for write failures. */
export class ResolverValidationError extends Error {
  constructor(public readonly fields: FieldError[]) {
    super('validation_failed');
  }
}

export interface RawItemPayload {
  labels?: unknown;
  descriptions?: unknown;
  properties?: unknown;
}

export interface ResolveItemInput {
  schemaId: string;
  payload: RawItemPayload;
}

export interface ResolverDeps {
  schemas: SchemaRegistry;
  wikibase: WikibaseApiClient;
}

export interface ResolveOptions {
  /** Preview mode: full validation, zero API calls (DESIGN.md §6). */
  dryRun?: boolean;
  /** Edit summary applied to every wbeditentity call (DESIGN.md §12). */
  summary?: string;
  /** Required when dryRun is false — identity used for every createItem() call. */
  auth?: WikibaseAuthenticator;
}

export interface CreatedEntitySummary {
  nodeId: string;
  qid: string;
  labels: Record<string, string>;
}

export interface PreviewNode {
  nodeId: string;
  schemaId: string;
  labels: Record<string, string>;
  dependsOn: string[];
  /** Label-search values that still need `wbsearchentities` at creation time (not resolved during preview). */
  pendingLabelSearches: string[];
}

export interface ResolveResult {
  dryRun: boolean;
  /** Human-readable description of what will be/was created, per DESIGN.md §6. */
  summary: string;
  nodes: PreviewNode[];
  /** Items actually created, in creation order — populated incrementally even on partial failure. */
  created: CreatedEntitySummary[];
  /** The root item's QID; present only once the whole tree was created successfully. */
  root?: string;
  /** Present when creation stopped partway through; `created` still reflects everything done so far. */
  error?: { nodeId: string; message: string };
}

type ClaimEntry =
  | { kind: 'resolved'; parsed: ParsedValue }
  | { kind: 'childRef'; nodeId: string }
  | { kind: 'ref'; refId: string; path: string }
  | { kind: 'label'; searchLabel: string; path: string };

interface PendingNode {
  nodeId: string;
  schemaId: string;
  labels: Record<string, string>;
  descriptions?: Record<string, string>;
  claims: Record<string, ClaimEntry[]>;
  dependsOn: Set<string>;
}

interface BuildContext {
  schemas: SchemaRegistry;
  nodes: Map<string, PendingNode>;
  /** local `$id` -> nodeId, shared across the whole payload tree so siblings can `$ref` each other. */
  refIndex: Map<string, string>;
  fieldErrors: FieldError[];
  nextAutoId: () => string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeAutoIdFactory(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `__auto_${counter}`;
  };
}

async function buildTree(
  schemaId: string,
  payload: RawItemPayload,
  ctx: BuildContext,
  nodeId: string,
  pathPrefix: string,
  depth: number,
): Promise<void> {
  if (depth > MAX_DEPTH) {
    ctx.fieldErrors.push({ path: pathPrefix, message: `Inline creation nesting exceeds the maximum depth of ${MAX_DEPTH}.` });
    return;
  }

  const schema = ctx.schemas.get(schemaId);
  if (!schema) {
    ctx.fieldErrors.push({ path: pathPrefix, message: `Unknown schema "${schemaId}".` });
    return;
  }

  const labelsRaw = payload.labels;
  if (!isPlainObject(labelsRaw) || Object.keys(labelsRaw).length === 0) {
    ctx.fieldErrors.push({ path: `${pathPrefix}.labels`, message: 'At least one label is required.' });
  }
  const labels = isPlainObject(labelsRaw) ? (labelsRaw as Record<string, string>) : {};

  const descriptionsRaw = payload.descriptions;
  const descriptions = isPlainObject(descriptionsRaw) ? (descriptionsRaw as Record<string, string>) : undefined;

  const rawProperties = isPlainObject(payload.properties) ? (payload.properties as Record<string, unknown>) : {};
  const knownPids = new Set(schema.properties.map((p) => p.pid));
  for (const pid of Object.keys(rawProperties)) {
    if (!knownPids.has(pid)) {
      ctx.fieldErrors.push({ path: `${pathPrefix}.properties.${pid}`, message: `"${pid}" is not a property of schema "${schemaId}".` });
    }
  }

  const claims: Record<string, ClaimEntry[]> = {};
  const dependsOn = new Set<string>();

  for (const propSpec of schema.properties) {
    const basePath = `${pathPrefix}.properties.${propSpec.pid}`;
    const rawValues = rawProperties[propSpec.pid];
    const values = rawValues === undefined ? [] : rawValues;

    if (!Array.isArray(values)) {
      ctx.fieldErrors.push({ path: basePath, message: 'Expected an array of values.' });
      continue;
    }
    if (values.length < propSpec.cardinality.min) {
      ctx.fieldErrors.push({
        path: basePath,
        message: `Expected at least ${propSpec.cardinality.min} value(s) for "${propSpec.labels.en}".`,
      });
    }
    if (propSpec.cardinality.max !== null && values.length > propSpec.cardinality.max) {
      ctx.fieldErrors.push({
        path: basePath,
        message: `Expected at most ${propSpec.cardinality.max} value(s) for "${propSpec.labels.en}".`,
      });
    }

    const parser = getParser(propSpec.datatype);
    const entries: ClaimEntry[] = [];

    for (let index = 0; index < values.length; index += 1) {
      const valuePath = `${basePath}[${index}]`;
      let parsed: ParsedValue;
      try {
        parsed = await parser.parse(values[index], { pid: propSpec.pid, property: propSpec, schemas: ctx.schemas });
      } catch (err) {
        ctx.fieldErrors.push({ path: valuePath, message: err instanceof Error ? err.message : String(err) });
        continue;
      }

      if (parsed.snakType === 'value' || parsed.snakType === 'somevalue' || parsed.snakType === 'novalue') {
        entries.push({ kind: 'resolved', parsed });
      } else if (parsed.snakType === 'pending-create') {
        const createSpec = parsed.createSpec;
        if (!createSpec) {
          ctx.fieldErrors.push({ path: valuePath, message: 'Internal error: pending-create value missing createSpec.' });
          continue;
        }
        const childNodeId = createSpec.localId ?? ctx.nextAutoId();
        if (createSpec.localId) {
          if (ctx.refIndex.has(createSpec.localId) && ctx.refIndex.get(createSpec.localId) !== childNodeId) {
            ctx.fieldErrors.push({ path: valuePath, message: `Duplicate "$id": "${createSpec.localId}".` });
          }
          ctx.refIndex.set(createSpec.localId, childNodeId);
        }
        dependsOn.add(childNodeId);
        entries.push({ kind: 'childRef', nodeId: childNodeId });
        await buildTree(
          createSpec.schemaId,
          { labels: createSpec.labels, descriptions: createSpec.descriptions, properties: createSpec.properties },
          ctx,
          childNodeId,
          valuePath,
          depth + 1,
        );
      } else if (parsed.snakType === 'pending-ref') {
        entries.push({ kind: 'ref', refId: parsed.refId ?? '', path: valuePath });
      } else if (parsed.snakType === 'pending-label') {
        entries.push({ kind: 'label', searchLabel: parsed.searchLabel ?? '', path: valuePath });
      }
    }

    claims[propSpec.pid] = entries;
  }

  const instanceOfPid = config.wikibasePids.instanceOf;
  if (!instanceOfPid) {
    ctx.fieldErrors.push({ path: pathPrefix, message: 'WIKIBASE_INSTANCE_OF_PID is not configured.' });
  } else if (schema.instanceOf && schema.instanceOf.length > 0) {
    claims[instanceOfPid] = schema.instanceOf.map((qid) => ({
      kind: 'resolved',
      parsed: { snakType: 'value' as SnakType, dataValue: { type: 'wikibase-entityid', value: { id: qid } } },
    }));
  }

  ctx.nodes.set(nodeId, { nodeId, schemaId, labels, descriptions, claims, dependsOn });
}

/** Resolves every `$ref` claim to the nodeId its `$id` maps to, adding the missing dependency edge. */
function resolveRefs(ctx: BuildContext): void {
  for (const node of ctx.nodes.values()) {
    for (const entries of Object.values(node.claims)) {
      for (const entry of entries) {
        if (entry.kind === 'ref') {
          const targetNodeId = ctx.refIndex.get(entry.refId);
          if (!targetNodeId) {
            ctx.fieldErrors.push({ path: entry.path, message: `Unresolved "$ref": "${entry.refId}" (no matching "$id" found in this payload).` });
            continue;
          }
          node.dependsOn.add(targetNodeId);
        }
      }
    }
  }
}

function buildHumanSummary(ctx: BuildContext, order: string[]): string {
  const descriptions = order.map((nodeId) => {
    const node = ctx.nodes.get(nodeId);
    if (!node) return nodeId;
    const schema = ctx.schemas.get(node.schemaId);
    const label = node.labels.en ?? Object.values(node.labels)[0] ?? '(untitled)';
    return `${schema?.label ?? node.schemaId} "${label}"`;
  });
  if (descriptions.length === 0) return 'Nothing to create.';
  if (descriptions.length === 1) return `Will create 1 item: ${descriptions[0]}.`;
  return `Will create ${descriptions.length} items: ${descriptions.join(', ')}.`;
}

function toPreviewNodes(ctx: BuildContext, order: string[]): PreviewNode[] {
  return order.map((nodeId) => {
    const node = ctx.nodes.get(nodeId);
    if (!node) {
      return { nodeId, schemaId: '', labels: {}, dependsOn: [], pendingLabelSearches: [] };
    }
    const pendingLabelSearches: string[] = [];
    for (const entries of Object.values(node.claims)) {
      for (const entry of entries) {
        if (entry.kind === 'label') pendingLabelSearches.push(entry.searchLabel);
      }
    }
    return {
      nodeId: node.nodeId,
      schemaId: node.schemaId,
      labels: node.labels,
      dependsOn: Array.from(node.dependsOn),
      pendingLabelSearches,
    };
  });
}

/** Live-datatype double check against the actual wiki, per DESIGN.md §4. Only run outside dry-run. */
async function verifyLivePropertyDatatypes(wikibase: WikibaseApiClient, schemas: SchemaRegistry, node: PendingNode): Promise<void> {
  const schema = schemas.get(node.schemaId);
  if (!schema) return;
  for (const propSpec of schema.properties) {
    if (!node.claims[propSpec.pid]?.length) continue;
    const metadata = await wikibase.getPropertyMetadata(propSpec.pid);
    if (metadata.datatype && metadata.datatype !== propSpec.datatype) {
      throw new Error(
        `Property ${propSpec.pid} is declared as "${propSpec.datatype}" in schema "${node.schemaId}" but is "${metadata.datatype}" on the wiki.`,
      );
    }
  }
}

/** Resolves pending {label} claims via wbsearchentities, requiring exactly one match. Only run outside dry-run. */
async function resolveLabelClaims(wikibase: WikibaseApiClient, node: PendingNode): Promise<void> {
  for (const [pid, entries] of Object.entries(node.claims)) {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry.kind !== 'label') continue;
      const hits = await wikibase.searchEntities(entry.searchLabel);
      const exact = hits.filter((hit) => hit.label.toLowerCase() === entry.searchLabel.toLowerCase());
      const candidates = exact.length > 0 ? exact : hits;
      if (candidates.length !== 1) {
        throw new Error(
          `Could not uniquely resolve "${entry.searchLabel}" to a single item for ${pid} (found ${candidates.length} candidate(s)).`,
        );
      }
      entries[i] = {
        kind: 'resolved',
        parsed: { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: candidates[0].id } } },
      };
    }
  }
}

function buildWbEditEntityClaims(node: PendingNode, qidByNode: Map<string, string>, refIndex: Map<string, string>): Record<string, unknown[]> {
  const claims: Record<string, unknown[]> = {};
  for (const [pid, entries] of Object.entries(node.claims)) {
    claims[pid] = entries.map((entry) => {
      let dataValue: { type: string; value: unknown } | undefined;
      let snakType: SnakType = 'value';

      if (entry.kind === 'resolved') {
        dataValue = entry.parsed.dataValue;
        snakType = entry.parsed.snakType;
      } else if (entry.kind === 'childRef') {
        const qid = qidByNode.get(entry.nodeId);
        if (!qid) throw new Error(`Internal error: dependency "${entry.nodeId}" was not created before "${node.nodeId}".`);
        dataValue = { type: 'wikibase-entityid', value: { id: qid } };
      } else if (entry.kind === 'ref') {
        const targetNodeId = refIndex.get(entry.refId);
        const qid = targetNodeId ? qidByNode.get(targetNodeId) : undefined;
        if (!qid) throw new Error(`Internal error: "$ref" "${entry.refId}" was not resolved before "${node.nodeId}".`);
        dataValue = { type: 'wikibase-entityid', value: { id: qid } };
      } else {
        throw new Error(`Internal error: unresolved label claim on ${pid}.`);
      }

      return {
        mainsnak: { snaktype: snakType, property: pid, ...(dataValue ? { datavalue: dataValue } : {}) },
        type: 'statement',
        rank: 'normal',
      };
    });
  }
  return claims;
}

/**
 * The resolver described in DESIGN.md §6: validates `input.payload` against
 * `input.schemaId`, synthesizes the schema's "instance of" statement,
 * recursively resolves/creates inline `wikibase-item` sub-items depth-first
 * (with cycle detection and shared `$ref` reuse), and either stops short of
 * any API call (dryRun) or creates for real via `deps.wikibase`, reporting
 * partial-failure results.
 *
 * Throws ResolverValidationError for shape problems (caller maps this to a
 * 400 with the DESIGN.md §8 field-error shape). Write failures during real
 * creation are NOT thrown — they come back as `result.error`, alongside
 * whatever `result.created` already succeeded.
 */
export async function resolveItem(deps: ResolverDeps, input: ResolveItemInput, options: ResolveOptions = {}): Promise<ResolveResult> {
  const ctx: BuildContext = {
    schemas: deps.schemas,
    nodes: new Map(),
    refIndex: new Map(),
    fieldErrors: [],
    nextAutoId: makeAutoIdFactory(),
  };

  await buildTree(input.schemaId, input.payload, ctx, ROOT_NODE_ID, '$', 0);
  resolveRefs(ctx);

  if (ctx.fieldErrors.length > 0) {
    throw new ResolverValidationError(ctx.fieldErrors);
  }

  const depsMap = new Map<string, string[]>();
  for (const node of ctx.nodes.values()) {
    depsMap.set(node.nodeId, Array.from(node.dependsOn));
  }

  let order: string[];
  try {
    order = topologicalOrder(depsMap);
  } catch (err) {
    if (err instanceof CycleError) {
      throw new ResolverValidationError([{ path: '$', message: err.message }]);
    }
    throw err;
  }

  const previewNodes = toPreviewNodes(ctx, order);
  const summary = buildHumanSummary(ctx, order);

  if (options.dryRun) {
    return { dryRun: true, summary, nodes: previewNodes, created: [] };
  }

  if (!options.auth) {
    throw new Error('resolveItem: an authenticator is required when dryRun is false.');
  }

  const created: CreatedEntitySummary[] = [];
  const qidByNode = new Map<string, string>();

  for (const nodeId of order) {
    const node = ctx.nodes.get(nodeId);
    if (!node) continue;

    try {
      await verifyLivePropertyDatatypes(deps.wikibase, deps.schemas, node);
      await resolveLabelClaims(deps.wikibase, node);
    } catch (err) {
      return { dryRun: false, summary, nodes: previewNodes, created, error: { nodeId, message: err instanceof Error ? err.message : String(err) } };
    }

    let claims: Record<string, unknown[]>;
    try {
      claims = buildWbEditEntityClaims(node, qidByNode, ctx.refIndex);
    } catch (err) {
      return { dryRun: false, summary, nodes: previewNodes, created, error: { nodeId, message: err instanceof Error ? err.message : String(err) } };
    }

    try {
      const result = await deps.wikibase.createItem(
        { labels: node.labels, descriptions: node.descriptions, claims, summary: options.summary },
        options.auth,
      );
      qidByNode.set(nodeId, result.id);
      created.push({ nodeId, qid: result.id, labels: node.labels });
    } catch (err) {
      return { dryRun: false, summary, nodes: previewNodes, created, error: { nodeId, message: err instanceof Error ? err.message : String(err) } };
    }
  }

  return { dryRun: false, summary, nodes: previewNodes, created, root: qidByNode.get(ROOT_NODE_ID) };
}
