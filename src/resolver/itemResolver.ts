import { config } from '../config';
import { getParser } from '../datatypes/registry';
import type { ParsedValue, SnakType } from '../datatypes/types';
import type { SchemaRegistry } from '../schema/loadSchemas';
import type { PropertySpec } from '../schema/schemaTypes';
import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';
import { CycleError, topologicalOrder } from './dependencyGraph';
import {
  applyImpliedStatements,
  planImpliedStatementsPreview,
  type ImpliedStatementError,
  type ImpliedStatementPreviewEntry,
} from './impliedStatements';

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
  /** Implied statements (schema's `impliedStatements`) that would be added once this node's targets exist — see src/resolver/impliedStatements.ts. */
  impliedStatements: ImpliedStatementPreviewEntry[];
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
  /** Non-fatal: implied-statement writes (src/resolver/impliedStatements.ts) that failed after creation already fully succeeded. */
  impliedStatementErrors?: ImpliedStatementError[];
}

/**
 * A qualifier value is resolved value-only — never inline-created, never
 * `$ref` — so it's a strictly smaller union than ClaimEntry (DESIGN.md §6):
 * no `childRef`/`ref` variant exists to (mis)handle downstream.
 */
type QualifierClaimEntry = { kind: 'resolved'; parsed: ParsedValue } | { kind: 'label'; searchLabel: string; path: string };

interface ClaimQualifier {
  pid: string;
  entries: QualifierClaimEntry[];
}

// `ClaimEntry`/`PendingNode`/`BuildContext` are exported only for
// src/resolver/impliedStatements.ts, a sibling module within the resolver
// that needs to read already-built node/claim data for its post-creation
// pass — this is still "internal to the resolver module" (docs/resolver.md),
// not part of the public API consumed outside src/resolver/.
export type ClaimEntry =
  | { kind: 'resolved'; parsed: ParsedValue; qualifiers?: ClaimQualifier[] }
  | { kind: 'childRef'; nodeId: string; qualifiers?: ClaimQualifier[] }
  | { kind: 'ref'; refId: string; path: string; qualifiers?: ClaimQualifier[] }
  | { kind: 'label'; searchLabel: string; path: string; qualifiers?: ClaimQualifier[] };

export interface PendingNode {
  nodeId: string;
  schemaId: string;
  labels: Record<string, string>;
  descriptions?: Record<string, string>;
  claims: Record<string, ClaimEntry[]>;
  dependsOn: Set<string>;
}

export interface BuildContext {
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

/**
 * Validates and parses the `qualifiers` object of a `{ value, qualifiers }`
 * wrapper against `propSpec.qualifiers` (DESIGN.md §6): unknown qualifier
 * PIDs and cardinality violations become field errors; each declared
 * qualifier's values are parsed with the same datatype-parser registry a
 * top-level value of that datatype would use. Inline creation and `$ref`
 * are rejected for qualifier values — they never gain a dependsOn edge or
 * participate in the dependency graph.
 */
async function parseQualifiers(
  rawQualifiers: unknown,
  propSpec: PropertySpec,
  ctx: BuildContext,
  basePath: string,
): Promise<ClaimQualifier[]> {
  if (!isPlainObject(rawQualifiers)) {
    ctx.fieldErrors.push({ path: `${basePath}.qualifiers`, message: 'Expected an object of qualifier PID -> array of values.' });
    return [];
  }

  const declaredPids = new Set((propSpec.qualifiers ?? []).map((q) => q.pid));
  for (const pid of Object.keys(rawQualifiers)) {
    if (!declaredPids.has(pid)) {
      ctx.fieldErrors.push({
        path: `${basePath}.qualifiers.${pid}`,
        message: `"${pid}" is not a declared qualifier for "${propSpec.pid}".`,
      });
    }
  }

  const result: ClaimQualifier[] = [];
  for (const qualifierSpec of propSpec.qualifiers ?? []) {
    const qPath = `${basePath}.qualifiers.${qualifierSpec.pid}`;
    const rawList = rawQualifiers[qualifierSpec.pid];
    const list = rawList === undefined ? [] : rawList;

    if (!Array.isArray(list)) {
      ctx.fieldErrors.push({ path: qPath, message: 'Expected an array of values.' });
      continue;
    }
    if (list.length < qualifierSpec.cardinality.min) {
      ctx.fieldErrors.push({
        path: qPath,
        message: `Expected at least ${qualifierSpec.cardinality.min} qualifier value(s) for "${qualifierSpec.labels.en}".`,
      });
    }
    if (qualifierSpec.cardinality.max !== null && list.length > qualifierSpec.cardinality.max) {
      ctx.fieldErrors.push({
        path: qPath,
        message: `Expected at most ${qualifierSpec.cardinality.max} qualifier value(s) for "${qualifierSpec.labels.en}".`,
      });
    }
    if (list.length === 0) continue;

    const qParser = getParser(qualifierSpec.datatype);
    const qEntries: QualifierClaimEntry[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const entryPath = `${qPath}[${i}]`;
      let qParsed: ParsedValue;
      try {
        qParsed = await qParser.parse(list[i], { pid: qualifierSpec.pid, property: qualifierSpec, schemas: ctx.schemas });
      } catch (err) {
        ctx.fieldErrors.push({ path: entryPath, message: err instanceof Error ? err.message : String(err) });
        continue;
      }
      if (qParsed.snakType === 'pending-create' || qParsed.snakType === 'pending-ref') {
        ctx.fieldErrors.push({ path: entryPath, message: 'Inline item creation and "$ref" are not supported for qualifier values.' });
        continue;
      }
      qEntries.push(
        qParsed.snakType === 'pending-label'
          ? { kind: 'label', searchLabel: qParsed.searchLabel ?? '', path: entryPath }
          : { kind: 'resolved', parsed: qParsed },
      );
    }
    if (qEntries.length > 0) {
      result.push({ pid: qualifierSpec.pid, entries: qEntries });
    }
  }

  return result;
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
      const raw = values[index];

      // A value with qualifiers is wrapped as { value, qualifiers }, detected
      // by the presence of a "qualifiers" key — none of wikibase-item's bare
      // shapes (QID string, { id }, { label }, { $ref }, { create }) ever use
      // that key, so a bare value is never mistaken for the wrapper.
      let rawValue: unknown = raw;
      let rawQualifiers: unknown;
      if (isPlainObject(raw) && 'qualifiers' in raw) {
        if (!('value' in raw)) {
          ctx.fieldErrors.push({ path: valuePath, message: 'A value with "qualifiers" must also include "value".' });
          continue;
        }
        rawValue = raw.value;
        rawQualifiers = raw.qualifiers;
      }

      let parsed: ParsedValue;
      try {
        parsed = await parser.parse(rawValue, { pid: propSpec.pid, property: propSpec, schemas: ctx.schemas });
      } catch (err) {
        ctx.fieldErrors.push({ path: valuePath, message: err instanceof Error ? err.message : String(err) });
        continue;
      }

      const qualifiers =
        rawQualifiers === undefined ? undefined : await parseQualifiers(rawQualifiers, propSpec, ctx, valuePath);

      if (parsed.snakType === 'value' || parsed.snakType === 'somevalue' || parsed.snakType === 'novalue') {
        entries.push({ kind: 'resolved', parsed, qualifiers });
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
        entries.push({ kind: 'childRef', nodeId: childNodeId, qualifiers });
        await buildTree(
          createSpec.schemaId,
          { labels: createSpec.labels, descriptions: createSpec.descriptions, properties: createSpec.properties },
          ctx,
          childNodeId,
          valuePath,
          depth + 1,
        );
      } else if (parsed.snakType === 'pending-ref') {
        entries.push({ kind: 'ref', refId: parsed.refId ?? '', path: valuePath, qualifiers });
      } else if (parsed.snakType === 'pending-label') {
        entries.push({ kind: 'label', searchLabel: parsed.searchLabel ?? '', path: valuePath, qualifiers });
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
  const impliedPlan = planImpliedStatementsPreview(ctx);
  return order.map((nodeId) => {
    const node = ctx.nodes.get(nodeId);
    if (!node) {
      return { nodeId, schemaId: '', labels: {}, dependsOn: [], pendingLabelSearches: [], impliedStatements: [] };
    }
    const pendingLabelSearches: string[] = [];
    for (const entries of Object.values(node.claims)) {
      for (const entry of entries) {
        if (entry.kind === 'label') pendingLabelSearches.push(entry.searchLabel);
        for (const qualifier of entry.qualifiers ?? []) {
          for (const qEntry of qualifier.entries) {
            if (qEntry.kind === 'label') pendingLabelSearches.push(qEntry.searchLabel);
          }
        }
      }
    }
    return {
      nodeId: node.nodeId,
      schemaId: node.schemaId,
      labels: node.labels,
      dependsOn: Array.from(node.dependsOn),
      pendingLabelSearches,
      impliedStatements: impliedPlan.get(nodeId) ?? [],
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

/** Shared by resolveLabelClaims for both a top-level value and a qualifier value. */
async function resolveLabelToSnak(wikibase: WikibaseApiClient, pid: string, searchLabel: string): Promise<ParsedValue> {
  const hits = await wikibase.searchEntities(searchLabel);
  const exact = hits.filter((hit) => hit.label.toLowerCase() === searchLabel.toLowerCase());
  const candidates = exact.length > 0 ? exact : hits;
  if (candidates.length !== 1) {
    throw new Error(`Could not uniquely resolve "${searchLabel}" to a single item for ${pid} (found ${candidates.length} candidate(s)).`);
  }
  return { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id: candidates[0].id } } };
}

/** Resolves pending {label} claims (top-level and qualifier) via wbsearchentities. Only run outside dry-run. */
async function resolveLabelClaims(wikibase: WikibaseApiClient, node: PendingNode): Promise<void> {
  for (const [pid, entries] of Object.entries(node.claims)) {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry.kind === 'label') {
        entries[i] = { kind: 'resolved', parsed: await resolveLabelToSnak(wikibase, pid, entry.searchLabel), qualifiers: entry.qualifiers };
      }
      for (const qualifier of entries[i].qualifiers ?? []) {
        for (let j = 0; j < qualifier.entries.length; j += 1) {
          const qEntry = qualifier.entries[j];
          if (qEntry.kind === 'label') {
            qualifier.entries[j] = { kind: 'resolved', parsed: await resolveLabelToSnak(wikibase, qualifier.pid, qEntry.searchLabel) };
          }
        }
      }
    }
  }
}

/** Builds one qualifier's array of snaks for a claim, per Wikibase's `qualifiers`/`qualifiers-order` shape. */
function buildQualifierSnaks(qualifier: ClaimQualifier): unknown[] {
  return qualifier.entries.map((qEntry) => {
    if (qEntry.kind !== 'resolved') {
      throw new Error(`Internal error: unresolved qualifier claim on ${qualifier.pid}.`);
    }
    return {
      snaktype: qEntry.parsed.snakType,
      property: qualifier.pid,
      ...(qEntry.parsed.dataValue ? { datavalue: qEntry.parsed.dataValue } : {}),
    };
  });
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

      const claim: Record<string, unknown> = {
        mainsnak: { snaktype: snakType, property: pid, ...(dataValue ? { datavalue: dataValue } : {}) },
        type: 'statement',
        rank: 'normal',
      };

      const qualifiers = (entry.qualifiers ?? []).filter((q) => q.entries.length > 0);
      if (qualifiers.length > 0) {
        claim.qualifiers = Object.fromEntries(qualifiers.map((q) => [q.pid, buildQualifierSnaks(q)]));
        claim['qualifiers-order'] = qualifiers.map((q) => q.pid);
      }

      return claim;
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

  // Second pass, run only once the whole tree above has been created
  // successfully (never after a partial failure, never during dryRun — see
  // src/resolver/impliedStatements.ts). A write failure here is reported
  // non-fatally; the main creation already fully succeeded by this point.
  const impliedStatementErrors = await applyImpliedStatements(ctx, qidByNode, options.auth, deps.wikibase, options.summary);

  return {
    dryRun: false,
    summary,
    nodes: previewNodes,
    created,
    root: qidByNode.get(ROOT_NODE_ID),
    ...(impliedStatementErrors.length > 0 ? { impliedStatementErrors } : {}),
  };
}
