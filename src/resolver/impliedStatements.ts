import type { ParsedValue } from '../datatypes/types';
import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';
import { resolveRefNodeId, type BuildContext, type ClaimEntry, type PendingNode } from './itemResolver';

/**
 * The post-creation "implied statements" pass (see `impliedStatementSchema`
 * in src/schema/schemaTypes.ts and DESIGN.md §6 / docs/resolver.md):
 *
 * A schema can declare `impliedStatements: [{ pid, subjectRef, valueRef,
 * qualifiers? }, ...]` at its root. For every node created under that
 * schema, `subjectRef` and `valueRef` (each `"$self"` or one of the
 * schema's own property pids) are resolved against that node, and the
 * resolver adds a `pid` statement on the `subjectRef` item with the
 * `valueRef` item as its value.
 *
 * The two endpoints are **not** symmetric: `subjectRef` is the item that
 * gets *mutated* (a new statement written onto it), so it resolves to
 * *any* QID the property's value names — a node created in this same
 * submission (inline `{ create: {...} }` or an in-payload `$ref`) just as
 * much as a bare pre-existing QID/`{id}`/`{label}` reference. `valueRef`
 * (and every qualifier's `valueRef`) is only ever *read*, never written
 * to, so it stays scoped to same-tree items only — using an arbitrary
 * pre-existing item's QID as a value is no different from any other
 * property value, but *only ever mutating items this submission actually
 * created* is the one guarantee that keeps this feature from silently
 * editing unrelated existing wiki items as a side effect of some other
 * item's `valueRef`.
 *
 * Declared qualifiers resolve a `valueRef` of their own, against the same
 * node, in one of two ways: a plain ref (`"$self"` or a property pid)
 * resolves to another same-tree node's QID exactly like `valueRef` does; a
 * `"<pid>.<qualifierPid>"` ref instead *copies* whatever literal value
 * `qualifierPid` already has on the specific claim entry that produced
 * the matching endpoint (`<pid>` must be this declaration's own
 * `subjectRef` or `valueRef`) — e.g. carrying a "series ordinal" qualifier
 * on "part of" over onto the reciprocal "has part" statement, even when
 * "part of" names a pre-existing album.
 *
 * This runs as a second pass, strictly after the whole tree has been
 * created (never after a partial failure, and never during `dryRun`) —
 * itemResolver.ts's `resolveItem()` makes exactly one call into this module
 * for that; everything else lives here.
 */

export interface ImpliedStatementError {
  pid: string;
  subjectQid: string;
  message: string;
}

/** One resolved qualifier snak for an implied statement, whichever of the two ways (ref or copy) it came from. */
interface ImpliedStatementQualifierPlan {
  pid: string;
  snakType: string;
  dataValue?: { type: string; value: unknown };
}

/** One resolved "add `impliedPid` on `subjectQid`, with `valueQid` as its value" opportunity. */
interface ImpliedStatementPlan {
  impliedPid: string;
  subjectQid: string;
  valueQid: string;
  qualifiers: ImpliedStatementQualifierPlan[];
}

/** One resolved qualifier for an implied statement, for preview/dry-run display (no QIDs exist yet). */
export interface ImpliedStatementPreviewQualifier {
  pid: string;
  /** Present for a plain ref (resolves to another same-tree node). */
  valueNodeId?: string;
  /** Present for a "<pid>.<qualifierPid>" ref (copies a literal value verbatim). */
  copiedValue?: unknown;
}

/** Describes one implied statement that *would* be added to a same-tree node, for preview/dry-run display (no QIDs exist yet). */
export interface ImpliedStatementPreviewEntry {
  pid: string;
  valueNodeId: string;
  qualifiers?: ImpliedStatementPreviewQualifier[];
}

/** Describes one implied statement that *would* be added to a pre-existing item (named by `subjectRef`, reached by bare QID/`{id}`/`{label}`), for preview/dry-run display. */
export interface ImpliedStatementPreviewOnExistingItem {
  qid: string;
  pid: string;
  valueNodeId: string;
  qualifiers?: ImpliedStatementPreviewQualifier[];
}

/** One endpoint `subjectRef`/`valueRef` resolved to, paired with the specific claim entry that produced it (undefined for `"$self"`), so a qualifier's copy-ref knows which entry's qualifiers to read. */
interface ResolvedEndpoint<T> {
  value: T;
  entry?: ClaimEntry;
}

/** Extracts the bare QID a `'resolved'` claim entry carries as a `wikibase-entityid` value, if any — a pre-existing item referenced directly, never a same-tree node. */
function extractBareQid(entry: ClaimEntry): string | undefined {
  if (entry.kind !== 'resolved') return undefined;
  const value = entry.parsed.dataValue?.value;
  if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
    const id = (value as { id?: unknown }).id;
    return typeof id === 'string' ? id : undefined;
  }
  return undefined;
}

/**
 * Resolves a `valueRef`/qualifier-`valueRef` to the same-tree node(s) it
 * points at, before anything is created — `"$self"` is always `node`
 * itself; a property pid resolves via that property's `childRef`/`ref`
 * claim entries (the only kinds that can point at a tree node before
 * creation — a bare QID/`{id}` value is always a pre-existing item, never
 * a same-tree node, as far as preview can tell).
 */
function resolveRefToNodeIds(node: PendingNode, ref: string, ctx: BuildContext): ResolvedEndpoint<string>[] {
  if (ref === '$self') return [{ value: node.nodeId }];
  const resolved: ResolvedEndpoint<string>[] = [];
  for (const entry of node.claims[ref] ?? []) {
    if (entry.kind === 'childRef') resolved.push({ value: entry.nodeId, entry });
    else if (entry.kind === 'ref') {
      const targetNodeId = resolveRefNodeId(ctx, entry.refId);
      if (targetNodeId) resolved.push({ value: targetNodeId, entry });
    }
  }
  return resolved;
}

/** Resolves a `subjectRef` to the bare pre-existing QID(s) it names, before anything is created — never `"$self"` (always a same-tree node, handled by `resolveRefToNodeIds`). */
function resolveSubjectRefToExistingQids(node: PendingNode, ref: string): ResolvedEndpoint<string>[] {
  if (ref === '$self') return [];
  const resolved: ResolvedEndpoint<string>[] = [];
  for (const entry of node.claims[ref] ?? []) {
    const qid = extractBareQid(entry);
    if (qid) resolved.push({ value: qid, entry });
  }
  return resolved;
}

/** Every literal (already-`resolved`) value a qualifier `qualifierPid` has on `entry`, if any. */
function copiedQualifierValues(entry: ClaimEntry | undefined, qualifierPid: string): ParsedValue[] {
  const qualifier = entry?.qualifiers?.find((q) => q.pid === qualifierPid);
  if (!qualifier) return [];
  return qualifier.entries.filter((e) => e.kind === 'resolved').map((e) => (e as { kind: 'resolved'; parsed: ParsedValue }).parsed);
}

/** Resolves a copy-ref's `"<pid>.<qualifierPid>"` to whichever endpoint's entry it names — `<pid>` must be this declaration's own `subjectRef` or `valueRef`. */
function originEntryForCopyRef(
  ref: string,
  subjectRef: string,
  valueRef: string,
  subjectEntry: ClaimEntry | undefined,
  valueEntry: ClaimEntry | undefined,
): { entry: ClaimEntry | undefined; qualifierPid: string } | undefined {
  const dot = ref.indexOf('.');
  if (dot === -1) return undefined;
  const propPid = ref.slice(0, dot);
  const qualifierPid = ref.slice(dot + 1);
  if (propPid === subjectRef) return { entry: subjectEntry, qualifierPid };
  if (propPid === valueRef) return { entry: valueEntry, qualifierPid };
  return undefined;
}

/** Resolves one implied-statement entry's `qualifiers`, for preview display, against the matched (subject, value) endpoints. */
function buildPreviewQualifiers(
  qualifierDecls: { pid: string; valueRef: string }[] | undefined,
  decl: { subjectRef: string; valueRef: string },
  subjectEntry: ClaimEntry | undefined,
  valueEntry: ClaimEntry | undefined,
  node: PendingNode,
  ctx: BuildContext,
): ImpliedStatementPreviewQualifier[] {
  const qualifiers: ImpliedStatementPreviewQualifier[] = [];
  for (const qualifierDecl of qualifierDecls ?? []) {
    const copyRef = originEntryForCopyRef(qualifierDecl.valueRef, decl.subjectRef, decl.valueRef, subjectEntry, valueEntry);
    if (copyRef) {
      for (const parsed of copiedQualifierValues(copyRef.entry, copyRef.qualifierPid)) {
        qualifiers.push({ pid: qualifierDecl.pid, copiedValue: parsed.dataValue?.value });
      }
      continue;
    }
    for (const qualifierNode of resolveRefToNodeIds(node, qualifierDecl.valueRef, ctx)) {
      qualifiers.push({ pid: qualifierDecl.pid, valueNodeId: qualifierNode.value });
    }
  }
  return qualifiers;
}

/**
 * The dry-run/preview counterpart to `planImpliedStatements` below, for the
 * common case: `subjectRef` names another node *also created in this same
 * submission*. Resolves `subjectRef`/`valueRef` to tree nodeIds and records
 * one preview entry per resolved (subject, value) pair, keyed by the
 * subject nodeId (the node that would receive the new statement). See
 * `planImpliedStatementsPreviewOnExistingItems` for the case where
 * `subjectRef` instead names a pre-existing item.
 */
export function planImpliedStatementsPreview(ctx: BuildContext): Map<string, ImpliedStatementPreviewEntry[]> {
  const result = new Map<string, ImpliedStatementPreviewEntry[]>();

  for (const node of ctx.nodes.values()) {
    const schema = ctx.schemas.get(node.schemaId);
    if (!schema) continue;

    for (const decl of schema.impliedStatements ?? []) {
      const subjectEndpoints = resolveRefToNodeIds(node, decl.subjectRef, ctx);
      const valueEndpoints = resolveRefToNodeIds(node, decl.valueRef, ctx);
      if (subjectEndpoints.length === 0 || valueEndpoints.length === 0) continue;

      for (const subjectEndpoint of subjectEndpoints) {
        for (const valueEndpoint of valueEndpoints) {
          const qualifiers = buildPreviewQualifiers(decl.qualifiers, decl, subjectEndpoint.entry, valueEndpoint.entry, node, ctx);
          const list = result.get(subjectEndpoint.value) ?? [];
          list.push({ pid: decl.pid, valueNodeId: valueEndpoint.value, ...(qualifiers.length > 0 ? { qualifiers } : {}) });
          result.set(subjectEndpoint.value, list);
        }
      }
    }
  }

  return result;
}

/**
 * The dry-run/preview counterpart for the other case: `subjectRef` names a
 * bare pre-existing QID/`{id}`/`{label}` reference rather than a node also
 * created in this submission. Unlike the same-tree case, there's no
 * `PreviewNode` to key these by (the subject isn't part of the tree at
 * all), so they're returned as a flat list instead — wired to
 * `ResolveResult.impliedStatementsOnExistingItems` by itemResolver.ts.
 */
export function planImpliedStatementsPreviewOnExistingItems(ctx: BuildContext): ImpliedStatementPreviewOnExistingItem[] {
  const result: ImpliedStatementPreviewOnExistingItem[] = [];

  for (const node of ctx.nodes.values()) {
    const schema = ctx.schemas.get(node.schemaId);
    if (!schema) continue;

    for (const decl of schema.impliedStatements ?? []) {
      const subjectEndpoints = resolveSubjectRefToExistingQids(node, decl.subjectRef);
      const valueEndpoints = resolveRefToNodeIds(node, decl.valueRef, ctx);
      if (subjectEndpoints.length === 0 || valueEndpoints.length === 0) continue;

      for (const subjectEndpoint of subjectEndpoints) {
        for (const valueEndpoint of valueEndpoints) {
          const qualifiers = buildPreviewQualifiers(decl.qualifiers, decl, subjectEndpoint.entry, valueEndpoint.entry, node, ctx);
          result.push({
            qid: subjectEndpoint.value,
            pid: decl.pid,
            valueNodeId: valueEndpoint.value,
            ...(qualifiers.length > 0 ? { qualifiers } : {}),
          });
        }
      }
    }
  }

  return result;
}

/** Resolves a claim entry to the concrete QID it points at, if any (no API calls). */
function resolveEntryToQid(entry: ClaimEntry, ctx: BuildContext, qidByNode: Map<string, string>): string | undefined {
  if (entry.kind === 'childRef') {
    return qidByNode.get(entry.nodeId);
  }
  if (entry.kind === 'ref') {
    const targetNodeId = resolveRefNodeId(ctx, entry.refId);
    return targetNodeId ? qidByNode.get(targetNodeId) : undefined;
  }
  return extractBareQid(entry);
}

/**
 * Resolves a ref to the real QID(s) it points at, once every node has a
 * real QID in `qidByNode`. When `sameTreeQids` is given, a resolved QID
 * only qualifies if it's itself one of `sameTreeQids`'s values — i.e. a
 * node created in this same submission, not some unrelated item merely
 * referenced by QID/`{id}`/`{label}`; `valueRef` and qualifier `valueRef`s
 * always pass `sameTreeQids` (they're only ever read, so same-tree-ness
 * doesn't matter for safety — see the module doc comment above — but
 * resolving a value from an arbitrary pre-existing item isn't a case this
 * feature's callers need, so it stays scoped the same way it always has).
 * When omitted (used for `subjectRef` only), *any* resolved QID qualifies,
 * since `subjectRef` is the one thing actually being written to.
 */
function resolveRefToQids(
  node: PendingNode,
  ref: string,
  ctx: BuildContext,
  qidByNode: Map<string, string>,
  sameTreeQids?: Set<string>,
): ResolvedEndpoint<string>[] {
  if (ref === '$self') {
    const qid = qidByNode.get(node.nodeId);
    return qid ? [{ value: qid }] : [];
  }
  const resolved: ResolvedEndpoint<string>[] = [];
  for (const entry of node.claims[ref] ?? []) {
    const qid = resolveEntryToQid(entry, ctx, qidByNode);
    if (qid && (!sameTreeQids || sameTreeQids.has(qid))) resolved.push({ value: qid, entry });
  }
  return resolved;
}

/** Resolves one implied-statement entry's `qualifiers` against the matched (subject, value) claim entries, for the real apply pass. */
function buildQualifierPlans(
  qualifierDecls: { pid: string; valueRef: string }[] | undefined,
  decl: { subjectRef: string; valueRef: string },
  subjectEndpoint: ResolvedEndpoint<string>,
  valueEndpoint: ResolvedEndpoint<string>,
  node: PendingNode,
  ctx: BuildContext,
  qidByNode: Map<string, string>,
  sameTreeQids: Set<string>,
): ImpliedStatementQualifierPlan[] {
  const plans: ImpliedStatementQualifierPlan[] = [];
  for (const qualifierDecl of qualifierDecls ?? []) {
    const copyRef = originEntryForCopyRef(
      qualifierDecl.valueRef,
      decl.subjectRef,
      decl.valueRef,
      subjectEndpoint.entry,
      valueEndpoint.entry,
    );
    if (copyRef) {
      for (const parsed of copiedQualifierValues(copyRef.entry, copyRef.qualifierPid)) {
        plans.push({ pid: qualifierDecl.pid, snakType: parsed.snakType, dataValue: parsed.dataValue });
      }
      continue;
    }
    for (const qualifierEndpoint of resolveRefToQids(node, qualifierDecl.valueRef, ctx, qidByNode, sameTreeQids)) {
      plans.push({
        pid: qualifierDecl.pid,
        snakType: 'value',
        dataValue: { type: 'wikibase-entityid', value: { id: qualifierEndpoint.value } },
      });
    }
  }
  return plans;
}

/**
 * Finds every implied-statement opportunity across the whole tree, once
 * every node has a real QID in `qidByNode`. `subjectRef` resolves to *any*
 * QID (same-tree or pre-existing — see the module doc comment above);
 * `valueRef` and qualifier `valueRef`s stay scoped to same-tree QIDs only.
 */
function planImpliedStatements(ctx: BuildContext, qidByNode: Map<string, string>): ImpliedStatementPlan[] {
  const sameTreeQids = new Set(qidByNode.values());
  const plans: ImpliedStatementPlan[] = [];

  for (const node of ctx.nodes.values()) {
    const schema = ctx.schemas.get(node.schemaId);
    if (!schema) continue;

    for (const decl of schema.impliedStatements ?? []) {
      const subjectEndpoints = resolveRefToQids(node, decl.subjectRef, ctx, qidByNode);
      const valueEndpoints = resolveRefToQids(node, decl.valueRef, ctx, qidByNode, sameTreeQids);
      if (subjectEndpoints.length === 0 || valueEndpoints.length === 0) continue;

      for (const subjectEndpoint of subjectEndpoints) {
        for (const valueEndpoint of valueEndpoints) {
          const qualifiers = buildQualifierPlans(decl.qualifiers, decl, subjectEndpoint, valueEndpoint, node, ctx, qidByNode, sameTreeQids);
          plans.push({ impliedPid: decl.pid, subjectQid: subjectEndpoint.value, valueQid: valueEndpoint.value, qualifiers });
        }
      }
    }
  }

  return plans;
}

/** Builds the `qualifiers`/`qualifiers-order` portion of an implied statement's claim, grouping same-pid values together. */
function buildImpliedQualifiers(qualifiers: ImpliedStatementQualifierPlan[]): { qualifiers?: Record<string, unknown[]>; 'qualifiers-order'?: string[] } {
  if (qualifiers.length === 0) return {};

  const byPid = new Map<string, ImpliedStatementQualifierPlan[]>();
  for (const qualifier of qualifiers) {
    const list = byPid.get(qualifier.pid) ?? [];
    list.push(qualifier);
    byPid.set(qualifier.pid, list);
  }

  return {
    qualifiers: Object.fromEntries(
      Array.from(byPid.entries()).map(([pid, qs]) => [
        pid,
        qs.map((q) => ({ snaktype: q.snakType, property: pid, ...(q.dataValue ? { datavalue: q.dataValue } : {}) })),
      ]),
    ),
    'qualifiers-order': Array.from(byPid.keys()),
  };
}

/**
 * The real pass: computes the plan, then calls
 * `WikibaseApiClient.addClaims()` once per opportunity — including on a
 * pre-existing item named by `subjectRef`, not just same-tree items (see
 * the module doc comment above). Never throws for a write failure — by the
 * time this runs, the main creation already fully succeeded, so a failure
 * here is reported as a non-fatal entry in the returned array (wired to
 * `ResolveResult.impliedStatementErrors` by itemResolver.ts) rather than
 * as a creation failure.
 */
export async function applyImpliedStatements(
  ctx: BuildContext,
  qidByNode: Map<string, string>,
  auth: WikibaseAuthenticator,
  wikibase: WikibaseApiClient,
  summary?: string,
): Promise<ImpliedStatementError[]> {
  const plans = planImpliedStatements(ctx, qidByNode);
  const errors: ImpliedStatementError[] = [];

  for (const plan of plans) {
    const claim = {
      mainsnak: {
        snaktype: 'value',
        property: plan.impliedPid,
        datavalue: { type: 'wikibase-entityid', value: { id: plan.valueQid } },
      },
      type: 'statement',
      rank: 'normal',
      ...buildImpliedQualifiers(plan.qualifiers),
    };

    try {
      await wikibase.addClaims(plan.subjectQid, { [plan.impliedPid]: [claim] }, auth, summary);
    } catch (err) {
      errors.push({ pid: plan.impliedPid, subjectQid: plan.subjectQid, message: err instanceof Error ? err.message : String(err) });
    }
  }

  return errors;
}
