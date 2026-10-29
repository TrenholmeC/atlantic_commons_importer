import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { WikibaseAuthenticator } from '../wikibase/authenticator';
import { resolveRefNodeId, type BuildContext, type ClaimEntry } from './itemResolver';

/**
 * The post-creation "implied statements" pass (see `impliedStatementSchema`
 * in src/schema/schemaTypes.ts and DESIGN.md §6 / docs/resolver.md):
 *
 * A property can declare `impliedStatements: [{ pid }, ...]`. Whenever that
 * property's value, on any node in the tree, resolves to the QID of
 * *another node also created in this same submission*, the resolver adds a
 * reciprocal `pid` statement on that other item, pointing back at the node
 * that held the original value — deliberately scoped to same-tree items
 * only, never to an arbitrary pre-existing item reached by bare
 * QID/`{id}`/`{label}` (editing an unrelated existing wiki item as a side
 * effect would be a much bigger behavior change than this feature intends).
 *
 * This runs as a second pass, strictly after the whole tree has been
 * created (never after a partial failure, and never during `dryRun`) —
 * itemResolver.ts's `resolveItem()` makes exactly one call into this module
 * for that; everything else lives here.
 */

export interface ImpliedStatementError {
  pid: string;
  targetQid: string;
  message: string;
}

/** One resolved "add `impliedPid` on `targetQid`, pointing at `sourceNodeId`'s QID" opportunity. */
interface ImpliedStatementPlan {
  impliedPid: string;
  sourceNodeId: string;
  targetQid: string;
}

/** Describes one implied statement that *would* be added, for preview/dry-run display (no QIDs exist yet). */
export interface ImpliedStatementPreviewEntry {
  pid: string;
  targetNodeId: string;
}

/** Resolves a claim entry to the concrete QID it points at, if any (no API calls). */
function resolveEntryQid(entry: ClaimEntry, ctx: BuildContext, qidByNode: Map<string, string>): string | undefined {
  if (entry.kind === 'childRef') {
    return qidByNode.get(entry.nodeId);
  }
  if (entry.kind === 'ref') {
    const targetNodeId = resolveRefNodeId(ctx, entry.refId);
    return targetNodeId ? qidByNode.get(targetNodeId) : undefined;
  }
  if (entry.kind === 'resolved') {
    const value = entry.parsed.dataValue?.value;
    if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
      const id = (value as { id?: unknown }).id;
      return typeof id === 'string' ? id : undefined;
    }
  }
  return undefined;
}

/**
 * Finds every same-tree implied-statement opportunity across the whole
 * tree, once every node has a real QID in `qidByNode`. A value only
 * qualifies if the QID it resolves to is itself one of `qidByNode`'s
 * values — i.e. a node created in this same submission, not some unrelated
 * item that merely happens to be referenced by QID/`{id}`/`{label}`.
 */
function planImpliedStatements(ctx: BuildContext, qidByNode: Map<string, string>): ImpliedStatementPlan[] {
  const sameTreeQids = new Set(qidByNode.values());
  const plans: ImpliedStatementPlan[] = [];

  for (const node of ctx.nodes.values()) {
    const schema = ctx.schemas.get(node.schemaId);
    if (!schema) continue;

    for (const propSpec of schema.properties) {
      const impliedStatements = propSpec.impliedStatements;
      if (!impliedStatements || impliedStatements.length === 0) continue;

      for (const entry of node.claims[propSpec.pid] ?? []) {
        const targetQid = resolveEntryQid(entry, ctx, qidByNode);
        if (!targetQid || !sameTreeQids.has(targetQid)) continue;

        for (const implied of impliedStatements) {
          plans.push({ impliedPid: implied.pid, sourceNodeId: node.nodeId, targetQid });
        }
      }
    }
  }

  return plans;
}

/**
 * The dry-run/preview counterpart: describes what *would* be implied,
 * keyed by the nodeId that holds the implying value, without ever needing
 * a real QID (none exist yet in preview) and without any API call. Only
 * `childRef`/`ref` entries can qualify here, since those are the only
 * claim-entry kinds that can point at a tree node before anything is
 * created — a bare QID/`{id}` value is always a pre-existing item as far
 * as preview can tell (see module doc comment above).
 */
export function planImpliedStatementsPreview(ctx: BuildContext): Map<string, ImpliedStatementPreviewEntry[]> {
  const result = new Map<string, ImpliedStatementPreviewEntry[]>();

  for (const node of ctx.nodes.values()) {
    const schema = ctx.schemas.get(node.schemaId);
    if (!schema) continue;

    for (const propSpec of schema.properties) {
      const impliedStatements = propSpec.impliedStatements;
      if (!impliedStatements || impliedStatements.length === 0) continue;

      for (const entry of node.claims[propSpec.pid] ?? []) {
        let targetNodeId: string | undefined;
        if (entry.kind === 'childRef') targetNodeId = entry.nodeId;
        else if (entry.kind === 'ref') targetNodeId = resolveRefNodeId(ctx, entry.refId);
        if (!targetNodeId) continue;

        const list = result.get(node.nodeId) ?? [];
        for (const implied of impliedStatements) {
          list.push({ pid: implied.pid, targetNodeId });
        }
        result.set(node.nodeId, list);
      }
    }
  }

  return result;
}

/**
 * The real pass: computes the plan, then calls
 * `WikibaseApiClient.addClaims()` once per opportunity. Never throws for a
 * write failure — by the time this runs, the main creation already fully
 * succeeded, so a failure here is reported as a non-fatal entry in the
 * returned array (wired to `ResolveResult.impliedStatementErrors` by
 * itemResolver.ts) rather than as a creation failure.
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
    const sourceQid = qidByNode.get(plan.sourceNodeId);
    if (!sourceQid) continue; // should be unreachable post-creation; defensive only

    const claim = {
      mainsnak: {
        snaktype: 'value',
        property: plan.impliedPid,
        datavalue: { type: 'wikibase-entityid', value: { id: sourceQid } },
      },
      type: 'statement',
      rank: 'normal',
    };

    try {
      await wikibase.addClaims(plan.targetQid, { [plan.impliedPid]: [claim] }, auth, summary);
    } catch (err) {
      errors.push({ pid: plan.impliedPid, targetQid: plan.targetQid, message: err instanceof Error ? err.message : String(err) });
    }
  }

  return errors;
}
