# Item resolver

The full design for `src/resolver/itemResolver.ts`: the algorithm plus the
internal node/graph representation (deliberately not exposed outside the
module). DESIGN.md §6 has just a brief pointer here.

## Algorithm

1. **Validate shape** top-down: for the root schema and payload, run every
   property's datatype parser, recursing into `{create: {...}}` nodes by
   validating them against their own schema (producing a tree, not yet
   created). For every node (root or inline), also synthesize an
   "instance of" statement from that node's schema's top-level
   `instanceOf` array, using the formatter-style PID configured in
   `config.wikibasePids.instanceOf` — this happens unconditionally and is
   never read from the submitted payload's `properties`.
2. **Flatten to a dependency graph**: every `{create}` node becomes a
   pending node; a node's dependencies are its own nested `{create}`
   children. (Item schemas for everyday entities are shallow — people,
   orgs, places — so in practice this is a small tree, not a general
   graph; but the algorithm handles arbitrary nesting depth.)
3. **Cycle detection**: reject if a `{create}` node is found to (indirectly)
   reference itself — inline creation has no way to produce a cycle
   intentionally, so any cycle found is a payload error, not a valid
   use case (e.g. two organizations each inline-creating the other as
   employer).
4. **Create depth-first, leaves first**: for each leaf `{create}` node
   (no un-created dependencies), call the Wikibase API client's
   `createItem()`, obtain its new QID, and substitute that QID wherever
   the node was referenced (including possibly multiple sibling
   properties pointing at the *same* inline object via a `$ref` id — see
   below).
5. Repeat until only the root remains, then create the root item with all
   its now-fully-resolved statements.
6. **Partial failure handling**: creations already performed are **not**
   rolled back (Wikibase has no multi-entity transaction primitive) — but
   the API response includes every QID created so far, plus which step
   failed, so the caller/form can show the user exactly what exists and
   let them fix just the remaining piece (e.g. re-submit referencing the
   already-created organization by QID instead of re-creating it).

## Generic `$id`/`$ref`: any value, any datatype

`$id`/`$ref` is not specific to `wikibase-item` or to inline creation — it's
a generic tagging mechanism recognized by the resolver's value-processing
loop itself, *before* a value is handed to its datatype parser (so no
datatype parser needs to know about it; `wikibaseItemParser` in particular
only ever sees its own bare shapes — QID string, `{ id }`, `{ label }`,
`{ create }` — never `{ $ref }`, which is intercepted earlier). Two
generic wrapper shapes are recognized per submitted value, alongside (and
composable with) the `{ value, qualifiers }` wrapper from
`docs/schema-format.md`:

```jsonc
"properties": {
  // Tags this value with a local id. "value" is whatever that property's
  // datatype would otherwise accept bare — a plain value, a { label }
  // search, or an inline { create } object. "qualifiers" is optional and
  // orthogonal, exactly as in the plain { value, qualifiers } wrapper.
  "P40": [{ "$id": "orcid1", "value": "0000-0001-2345-6789" }],

  // Substitutes whatever "$id": "orcid1" ends up resolving to, once it's
  // known — of *any* datatype, not just wikibase-item.
  "P41": [{ "$ref": "orcid1" }]
}
```

`$id` and `value`/`$ref` are the only two keys this detection looks for —
neither collides with any datatype parser's own bare shapes, so a bare
value is never mistaken for one of these wrappers. `$ref` stands entirely
on its own (it cannot be combined with `value` or `$id` on the same entry);
a `$ref` entry may still carry its own `qualifiers`, independent of
whatever qualifiers the original `$id`-tagged occurrence had.

Inline item creation keeps working as a special case of this: `{ create:
{...} }` is just one possible `value`, so `{ "$id": "org1", "value": {
"create": {...} } }` tags the eventual created item the same way
`{ "$ref": "org1" }` always has. The older, nested `create.$id` (`{
"create": { "$id": "org1", ... } }`) is also still supported unchanged —
both forms register into the same place; if a value somehow carried both,
the outer `$id` wins.

```jsonc
"properties": {
  "P18": { "create": { "$id": "org1", "schema": "organization", "labels": {"en": "Bedford Institute of Oceanography"} } },
  "P19": { "$ref": "org1" }
}
```

The resolver creates `org1` once and substitutes its QID at every `$ref`
site — and the same is true for a plain value, or a `{ label }` search
result, tagged with `$id` instead.

### The `$id` registry: `idIndex`

Every tagged value registers into one `idIndex: Map<string, IdBinding>`,
shared across the whole payload tree (replacing what used to be a
item-creation-only `refIndex: Map<$id, nodeId>`). An `IdBinding` is one of:

- `{ kind: 'node', nodeId }` — the `$id` tags an inline `{ create }` value;
  a `$ref` to it means "substitute this node's eventual QID," exactly the
  original item-creation mechanic.
- `{ kind: 'entry', ownerNodeId, pid, index }` — the `$id` tags any other
  value (a plain value, or a still-pending `{ label }` search), identified
  by *where that value's `ClaimEntry` lives* — which node, which property,
  which index in that property's array — rather than by a copy of the value
  taken at tag time. This matters because a `{ label }` entry is mutated in
  place from `'label'` to `'resolved'` later (`resolveLabelClaims`,
  immediately before its node is created); a `$ref` resolved against a
  snapshot taken at tag time would see the stale, unresolved placeholder.
  Resolving a `'ref'` claim entry (see "Claim entries" below) means reading
  *whatever is currently at* `ownerNodeId`'s claims, not a value cached
  earlier.

A `$ref` whose `$id` doesn't exist anywhere in the payload is a field error
("no matching \"$id\" found in this payload"), exactly as before — now
produced for any datatype, not just `wikibase-item`.

## Dry-run / preview mode

`POST /api/items/preview` runs steps 1–3 only (full validation, no API
calls) and returns the fully-resolved-as-far-as-possible claim tree plus
a human-readable summary ("will create 1 new Organization 'Bedford
Institute of Oceanography' and 1 Person 'Jane Doe' referencing it"), so
both the form and API clients can show a confirmation step before
committing writes.

"No API calls" is taken literally: two checks that *do* require a live
read are therefore deferred to the real `POST /api/items` path and never
attempted during preview —

- the live property-datatype double-check against the wiki
  (`docs/schema-format.md`), and
- resolving a `{ label: "..." }` value to a QID via `wbsearchentities`
  (`docs/datatype-parsers.md`).

A preview response reflects this by listing any still-pending `{label}`
searches on the relevant node (including ones nested under a value's
`qualifiers`, not just top-level values) rather than resolving them, and
by not re-verifying datatypes it can't check without a request. Both
checks run at the very start of creating each node for real, so a bad
property datatype or an ambiguous label still fails before anything is
written for that node (though earlier nodes in the same request may have
already been created — see partial-failure handling above).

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
  ready to serialize. Produced for any value that resolves immediately at
  tree-build time — which is every datatype's bare value, not just
  `wikibase-item`'s.
- `{ kind: 'childRef', nodeId }` — "substitute this node's QID once it's
  created." Produced directly from a `pending-create` `ParsedValue`
  (`wikibase-item`'s inline-creation shape — still the only datatype that
  produces this kind).
- `{ kind: 'ref', refId, path }` — "substitute whatever `$id: refId`
  resolves to," of *any* kind above (including another `'ref'`'s ultimate
  target, transitively). Produced directly by the generic `{ $ref: "..." }`
  detection in the value loop itself — *no* datatype parser is involved, so
  this is the same entry kind regardless of what datatype the property is.
  Converted to a `dependsOn` edge during `resolveRefs` (except when the
  `$id` lives on the same node as the `$ref` — see "Why cycle detection..."
  below), and resolved to a concrete snak at claim-build time via the
  shared `idIndex` (see "Generic `$id`/`$ref`" above).
- `{ kind: 'label', searchLabel, path }` — produced from a `pending-label`
  `ParsedValue`; resolved in place (mutated to `'resolved'`) by
  `resolveLabelClaims()` immediately before that node is created, never
  during a dry run.

This extra indirection exists because, at the point a value is parsed, its
eventual snak may not exist yet (inline creation, or a `{ label }` search)
or may be shared with another claim elsewhere in the tree (`$ref`) — a
plain `ParsedValue` has nowhere to carry "resolve this later, and here's
how."

## Qualifiers

A property's declared qualifiers (`docs/schema-format.md`) attach to one
specific *value* of that property, not the item as a whole — so they're
parsed alongside that value, as part of "Validate shape" above, not as a
separate pass:

1. If a submitted value is the `{ value, qualifiers }` wrapper shape
   (rather than a bare value), the resolver parses `value` exactly as it
   would a bare value of that property, then separately validates
   `qualifiers`: every key must be a PID declared in that property's
   `qualifiers` list (unknown PIDs are a field error), and each
   qualifier's array of values is cardinality-checked and parsed with
   `getParser(qualifierDatatype)` — the *same* registry a top-level value
   would use.
2. **Qualifier values are resolved value-only.** A `{ create: {...} }` or
   `{ $ref: "..." }` qualifier value is rejected as a field error rather
   than accepted. A `{ label: "..." }` qualifier value *is* accepted,
   resolved via the same deferred `wbsearchentities` lookup a top-level
   `{label}` value gets (see dry-run mode, above).
3. At claim-build time, a value's qualifiers become that claim's
   `qualifiers` map and `qualifiers-order` array, in the Wikibase
   `wbeditentity` claim shape:

   ```jsonc
   {
     "mainsnak": { "snaktype": "value", "property": "P26", "datavalue": { "type": "wikibase-entityid", "value": { "id": "Q100" } } },
     "type": "statement",
     "rank": "normal",
     "qualifiers": {
       "P45": [
         { "snaktype": "value", "property": "P45", "datavalue": { "type": "wikibase-entityid", "value": { "id": "Q200" } } },
         { "snaktype": "value", "property": "P45", "datavalue": { "type": "wikibase-entityid", "value": { "id": "Q201" } } }
       ]
     },
     "qualifiers-order": ["P45"]
   }
   ```

   A value with an empty (or omitted) qualifiers object produces a claim
   with no `qualifiers`/`qualifiers-order` keys at all — identical to a
   bare value.

### Qualifiers attach to a `ClaimEntry`, not a separate structure

Internally, `qualifiers?: ClaimQualifier[]` is a field on `ClaimEntry`
itself (every variant of the union carries it), not a parallel map keyed
some other way. `ClaimQualifier` is `{ pid, entries:
QualifierClaimEntry[] }`, where `QualifierClaimEntry` is deliberately a
*smaller* union than `ClaimEntry` — only `'resolved' | 'label'`, no
`'childRef' | 'ref'` — because qualifier values can never be inline-created
or `$ref`'d (step 2 above; `parseQualifiers()` rejects both as field
errors). That asymmetry means the type system itself guarantees a
qualifier can never end up with an unresolved dependency that
`buildWbEditEntityClaims()` would need a `qidByNode`/`refIndex` to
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
a `$ref` pointing back up at an ancestor's `$id` on an inline-created node
(a `$ref` to a plain value or a `{ label }` search can never itself
complete a cycle — see below). That's why `topologicalOrder()`
(`src/resolver/dependencyGraph.ts`) runs on the *fully resolved*
`dependsOn` sets — built from both direct `childRef` edges (known
immediately during the tree walk) and `ref` edges (only known after
`resolveRefs`, once every `$id` in the payload has been registered) —
rather than being folded into the tree-build recursion itself.

`resolveRefs` adds a `dependsOn` edge for a `'ref'` claim entry pointing at
whichever node *owns* the `$id` it targets — the created node itself for a
`'node'`-kind `IdBinding`, or the `ownerNodeId` of an `'entry'`-kind one
(see "Generic `$id`/`$ref`" above) — except when that owning node is the
very node the `$ref` lives in: a same-node `$ref` needs no edge, since
`resolveLabelClaims` already resolves every label in a node before that
node's own claims are built, and adding a self-edge would make
`topologicalOrder()` see a spurious one-node cycle.

## Deferred live checks

The live property-datatype check and `{label}` -> `wbsearchentities`
resolution are the only two steps that read from the live wiki (see
`docs/schema-format.md` and `docs/datatype-parsers.md` respectively). Both
are skipped entirely in `dryRun` mode and run immediately before creating
each node for real — see "Dry-run / preview mode" above for the "why."

## Implied statements (post-creation second pass)

A schema can declare `impliedStatements: [{ pid, subjectRef, valueRef,
qualifiers? }, ...]` at its root (enriched/validated at schema-load time —
see `docs/schema-format.md`). `subjectRef` and `valueRef` are each either
`"$self"` or one of the schema's own property pids. A qualifier's own
`valueRef` accepts either of those same two forms, *or*
`"<pid>.<qualifierPid>"`, which copies a qualifier's literal value instead
of resolving to a node (see point 3 below; `<pid>` must be this entry's own
`subjectRef` or `valueRef`). Once the whole tree above has been created
*successfully* — never after a partial failure, and never during `dryRun`
— `resolveItem()` makes one call into
`src/resolver/impliedStatements.ts`'s `applyImpliedStatements()`, which:

1. For every node created under a schema that declares `impliedStatements`,
   resolves `subjectRef` and `valueRef` against that node: `"$self"` is the
   node itself; a property pid resolves via that property's claim entries
   (the same `childRef`/`ref`/`resolved` logic `buildWbEditEntityClaims()`
   uses) to a concrete QID — keeping a reference to *which* claim entry
   produced it, so a qualifier's copy-ref (point 3) knows where to copy
   from.
2. *Any* resolved QID qualifies for either endpoint — a node created in
   this same submission just as much as a bare pre-existing
   QID/`{id}`/`{label}` reference. The two endpoints aren't symmetric in
   *why* that's safe, though: `subjectRef` is the item that gets
   *mutated*, so only ever touching items this submission actually
   created would be the natural restriction there — except `subjectRef`
   deliberately isn't restricted that way at all (linking a song to an
   *already-existing* album by QID must still tag that album with "has
   part" back). `valueRef` is only ever *read*, so there's no mutation
   risk to restrict in the first place — reading a pre-existing item's
   QID as a value is no different from any other property value doing
   the same. A qualifier's own plain `valueRef` is the one exception:
   it's checked against `qidByNode`'s *values* (same-tree only), simply
   because nothing concrete needs it relaxed yet.
3. For each match, resolves every declared qualifier: a plain `valueRef`
   resolves same-tree-only, as above; a `"<pid>.<qualifierPid>"` ref
   instead reads `<qualifierPid>` straight off the specific claim entry
   that produced `<pid>`'s endpoint (point 1) and copies its
   already-`resolved` snak (`snakType`/`dataValue`) verbatim — no
   same-tree check applies, since nothing is being newly referenced, just
   carried over. Then calls `WikibaseApiClient.addClaims()` (an `id=<qid>`
   `wbeditentity`, as opposed to `createItem()`'s `new=item`) to add the
   declared `pid` on the `subjectRef` item, with the `valueRef` item's
   QID as the value and every resolved qualifier attached.

A write failure here is reported non-fatally, as
`ResolveResult.impliedStatementErrors` (`{ pid, subjectQid, message }`) —
never as `result.error` — since by the time this pass runs the main
creation has already fully succeeded.

In `dryRun`/preview mode, the same module has two functions, keyed by
*where `subjectRef` resolves to*:

- `planImpliedStatementsPreview()` covers `subjectRef` naming a same-tree
  node: describes what *would* be implied (keyed by the `subjectRef`
  nodeId, not QID, since no QIDs exist yet) as an `impliedStatements`
  array on the relevant `PreviewNode`.
- `planImpliedStatementsPreviewOnExistingItems()` covers `subjectRef`
  naming a bare pre-existing QID/`{id}`/`{label}` reference instead —
  since there's no `PreviewNode` for an item outside the tree to attach
  this to, it's returned as a flat list instead, wired to
  `ResolveResult.impliedStatementsOnExistingItems`.

Each entry in either is `{ pid, valueNodeId?, valueQid?, qualifiers? }` —
`valueNodeId` when `valueRef` resolves to a same-tree node not yet
created, `valueQid` when it resolves to a bare pre-existing reference
instead (exactly one of the two is ever present); `planImpliedStatements`
entries on the `OnExistingItems` list additionally carry the subject's
own `qid`. Neither function ever calls the Wikibase client. Each preview
qualifier is `{ pid, valueNodeId }` for a plain ref (qualifier refs stay
same-tree-only, so there's no `valueQid` form here) or `{ pid,
copiedValue }` for a copy-ref (omitted entirely if the qualifier it would
copy from is itself still unresolved, e.g. a pending `{ label }` search).

### Cardinality waiver for an implied-covered inline-created property

This pass runs strictly *after* creation, so it can never itself satisfy
a `cardinality.min` check performed up front — a required property whose
only intended source of a value is an ancestor's own `impliedStatements`
would otherwise make creating that child impossible via the one path
meant to supply it automatically. `buildTree()` threads a
`cardinalityWaivers: Set<string>` through each recursive call for an
inline `{ create }` child: computed, at the point of recursion, as every
`pid` from the *parent* schema's own `impliedStatements` whose
`subjectRef` equals the property that caused this child to be created
(`docs/schema-format.md` "Cardinality and the implied-statements second
pass"). A pid in that set skips its `cardinality.min` check for that one
node only — `cardinality.max` is unaffected, and the waiver never applies
to the root node or a `$ref`'d one (this is scoped to inline `{ create }`
children specifically, reached through the exact property an
`impliedStatements` entry names as its `subjectRef`).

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
