# Item resolver — internal data structures

`src/resolver/itemResolver.ts` implements DESIGN.md §6. This doc covers
the internal node/graph representation, which is deliberately not exposed
outside the module.

## Node tree, not a literal payload tree

The payload submitted to `POST /api/items` is a nested JSON tree (inline
`{ create: {...} } ` objects can nest arbitrarily), but the resolver
flattens it into a flat `Map<nodeId, PendingNode>` plus a
`dependsOn: Set<string>` per node, rather than keeping the original
nesting. This is what makes shared `$ref` reuse and cycle detection
tractable: two different payload locations that both resolve to the same
inline object become *one* entry in the map (keyed by its `$id`, or an
auto-generated id if it has none), instead of two independent copies.

- The **root** item always has `nodeId === '$root'` (exported as
  `ROOT_NODE_ID`).
- Every inline `{ create }` without an explicit `$id` gets an
  auto-generated id (`__auto_1`, `__auto_2`, ...), scoped to a single
  `resolveItem()` call — these never leak into the API response, which
  only ever reports real QIDs.
- `$ref` targets are resolved in a second pass (`resolveRefs`), *after*
  the whole tree is built, specifically so a `$ref` can appear before its
  corresponding `$id` in the payload's property iteration order.

## Claim entries, not raw `ParsedValue`s

Each node's `claims: Record<pid, ClaimEntry[]>` holds one of four entry
kinds, not a plain `ParsedValue`:

- `{ kind: 'resolved', parsed }` — a real value/somevalue/novalue snak,
  ready to serialize.
- `{ kind: 'childRef', nodeId }` — "substitute this node's QID once it's
  created." Produced directly from a `pending-create` `ParsedValue`.
- `{ kind: 'ref', refId, path }` — "substitute whatever `$id: refId`
  resolves to." Produced from a `pending-ref` `ParsedValue`; converted to
  a `dependsOn` edge during `resolveRefs`, and resolved to a concrete QID
  at claim-build time via the shared `refIndex`.
- `{ kind: 'label', searchLabel, path }` — produced from a `pending-label`
  `ParsedValue`; resolved in place (mutated to `'resolved'`) by
  `resolveLabelClaims()` immediately before that node is created, never
  during a dry run.

This extra indirection exists because, at the point a `wikibase-item`
value is parsed, its eventual QID may not exist yet (inline creation) or
may be shared with another claim elsewhere in the tree (`$ref`) — a plain
`ParsedValue` has nowhere to carry "resolve this later, and here's how."

## Qualifiers attach to a `ClaimEntry`, not a separate structure

A property's declared qualifiers (DESIGN.md §4/§6) modify one specific
*value* of that property, so `qualifiers?: ClaimQualifier[]` is a field on
`ClaimEntry` itself (every variant of the union carries it), not a
parallel map keyed some other way. `ClaimQualifier` is `{ pid, entries:
QualifierClaimEntry[] }`, where `QualifierClaimEntry` is deliberately a
*smaller* union than `ClaimEntry` — only `'resolved' | 'label'`, no
`'childRef' | 'ref'` — because qualifier values can never be inline-created
or `$ref`'d (§4/§6 are explicit about this; `parseQualifiers()` rejects
both as field errors). That asymmetry means the type system itself
guarantees a qualifier can never end up with an unresolved dependency
that `buildWbEditEntityClaims()` would need a `qidByNode`/`refIndex` to
resolve — only `resolveLabelClaims()`'s plain `wbsearchentities` lookup
ever mutates a qualifier entry in place, exactly like it does for a
top-level `'label'` entry (see `resolveLabelToSnak()`, shared by both).

One consequence: qualifier entries are invisible to `dependsOn` and to
`topologicalOrder()` entirely — a qualifier `{ create }` would have had to
register a dependency edge the same way a top-level one does, but since
that shape is rejected before a `ClaimEntry` is ever produced for it,
there's nothing for the dependency graph to see.

## Why cycle detection runs on resolved deps, not the raw payload

A literal infinite payload is impossible (JSON is finite), so a
structural walk of `{ create }` nesting can never loop forever — the
`MAX_DEPTH` guard is only there to reject *pathologically deep* (but
still finite) nesting, per DESIGN.md §11. A genuine cycle instead requires
a `$ref` pointing back up at an ancestor's `$id`. That's why
`topologicalOrder()` (`src/resolver/dependencyGraph.ts`) runs on the
*fully resolved* `dependsOn` sets — built from both direct `childRef`
edges (known immediately during the tree walk) and `ref` edges (only
known after `resolveRefs`) — rather than being folded into the tree-build
recursion itself.

## Deferred live checks

The live property-datatype check (DESIGN.md §4) and `{label}` ->
`wbsearchentities` resolution (DESIGN.md §5.3) are the only two steps that
read from the live wiki. Both are skipped entirely in `dryRun` mode and
run immediately before creating each node for real — see the dry-run note
added to DESIGN.md §6 for the "why."

## Partial failure

`resolveItem()` never throws for a write failure (API error from
`WikibaseApiClient.createItem`, an unresolvable `{label}` search, or a
live-datatype mismatch) — it returns a `ResolveResult` with `error` set
and `created` populated with everything that *did* succeed, in creation
order, so the route layer (and ultimately the caller) can show exactly
what already exists. `ResolverValidationError` (thrown, not returned) is
reserved for shape problems caught *before* any write is attempted —
unknown schema/property ids, cardinality violations, unresolved `$ref`s,
cycles.
