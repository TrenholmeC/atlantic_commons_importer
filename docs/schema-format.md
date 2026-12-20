# Item schema format

The full spec for `src/schema/schemas/*.json` and their sibling
`properties.json`. DESIGN.md §4 has just a brief pointer here — this file
is the authoritative detail, including qualifiers.

An item schema is a JSON document describing one "shape" of item. It is NOT
a ShEx EntitySchema (the `M`-prefixed pages on-wiki) — it's a simpler,
form/API-oriented descriptor purpose-built for this tool. A future
extension could *generate* one from an EntitySchema (see DESIGN.md §13).

```jsonc
// schemas/person.json
// Note: all PIDs/QIDs below are illustrative placeholders for
// atlanticcommons.ca. They are assigned independently of any other
// Wikibase install and must be looked up/configured per deployment,
// not assumed from another wiki's numbering.
{
  "id": "person",
  "label": { "en": "Person", "fr-ca": "Personne" },
  "description": {
    "en": "A human being, with basic biographical statements.",
    "fr-ca": "Un être humain, avec des déclarations biographiques de base."
  },
  "labelLanguages": ["en", "fr-ca"],   // which label/description languages the form exposes
  "instanceOf": ["Q10"],               // auto-added "instance of" statement(s); see below
  "properties": [
    {
      "pid": "P22",
      "cardinality": { "min": 0, "max": 1 },
      "precisionHint": "day"
    },
    {
      "pid": "P15",
      "cardinality": { "min": 0, "max": 1 },
      "allowedValues": { "instanceOf": ["Q30"] }  // soft hint for autocomplete filtering
    },
    {
      "pid": "P40",
      "cardinality": { "min": 0, "max": 1 }
    },
    {
      "pid": "P18",
      "cardinality": { "min": 0, "max": null },  // repeatable
      "allowInlineCreation": true,
      "inlineSchema": "organization"             // schema id used to validate/create inline objects
    }
  ]
}
```

Note what's *not* here: a `datatype` or a `label` per property. Both are
facts about the property itself (fixed once, on-wiki), not about any one
schema that happens to use it — repeating either on every schema's
property entry just invited drift between schemas that share a property.
Instead, each schema directory carries one sibling `properties.json`
mapping every PID used by any schema in that directory to its datatype
and labels, loaded once by `loadSchemas()`:

```jsonc
// schemas/properties.json
{
  "P22": { "datatype": "time", "labels": { "en": "date of birth", "fr-ca": "date de naissance" } },
  "P15": { "datatype": "wikibase-item", "labels": { "en": "sex or gender", "fr-ca": "sexe ou genre" } },
  "P40": { "datatype": "external-id", "labels": { "en": "ORCID iD" } },
  "P18": { "datatype": "wikibase-item", "labels": { "en": "employer", "fr-ca": "employeur" } }
}
```

`labels.en` is required; `labels["fr-ca"]` is optional, since not every
property has a Canadian French translation yet (`P40` above has none).
`fr-ca` — not plain `fr` — is the only French variant this project uses
anywhere a language code is needed (schema `labelLanguages`, property
`labels`), since atlanticcommons.ca serves Atlantic Canada's Francophone
communities, not metropolitan France.

A schema's own top-level `label`/`description` — its display name, e.g.
"Person"/"Personne" above — use this exact same bilingual shape (`en`
required, `fr-ca` optional), rather than being plain strings. This is
*not* the same thing as `labelLanguages`: `labelLanguages` controls which
languages the *item being created* gets a label/description in, while a
schema's own `label`/`description` are fixed metadata about the schema
itself, shown in the schema list and the create-item form's title/heading
(`docs/web-form.md` "UI language switcher"), and follow the UI language
switcher the same way a property's own `labels` do.

`loadSchemas()` reads `properties.json` first, then enriches every
property entry it parses out of the directory's schema files with the
matching `datatype`/`labels` before validating/returning the schema — so
every downstream consumer (the resolver, the datatype parser registry,
the web form) still sees a `PropertySpec` with both present, exactly as
before; only the *on-disk authoring format* changed. A schema referencing
a PID with no entry in `properties.json` fails to load with a clear error
naming the offending PID, schema, and file. (In this project there is
currently one bundled schema directory, so in practice this is one global
properties file for the whole running app — "one per directory" is just
what keeps test fixtures, which use their own small schema directories,
isolated from the real one.)

This `properties.json` datatype is still a local, possibly stale claim —
the resolver separately double-checks it against live property metadata
at resolve time (via `WikibaseApiClient.getPropertyMetadata`) and rejects
the request if the two disagree, since properties can be retyped on-wiki
after a schema (or `properties.json`) was written.

The top-level `instanceOf` array is all a schema author needs to get an
"instance of" statement on every item created from this schema — the
resolver adds one such statement per listed QID automatically. It is
**not** declared as an entry in `properties`, and schemas should not add
one: which PID "instance of" maps to on atlanticcommons.ca is a
per-install setting (configured once, like the formatter-URL/format-regex
PIDs — see `config.wikibasePids`, and `docs/datatype-parsers.md` for the
external-id parser that reads them), not something every schema author
should have to know or repeat.

Key fields per property entry:

| Field | Purpose |
|---|---|
| `pid` | The Wikibase property ID. Its `datatype` and `labels` are looked up from the directory's `properties.json`, not declared here (see above). |
| `cardinality.min`/`max` | Drives both form validation (required / "add another") and API validation. `max: null` = unbounded. |
| `allowInlineCreation` + `inlineSchema` | Only meaningful for `wikibase-item` properties. Permits the value to be an inline object instead of a QID reference, validated against the named schema. |
| `allowedValues` | Optional soft constraint used for autocomplete suggestions (e.g. restrict `wbsearchentities` results to instances of a class); not strictly enforced unless `strict: true` is set. |
| `default` / `hidden` | Pre-filled values not exposed as form inputs, for cases other than "instance of" (which is handled by the top-level `instanceOf` field instead, see above). |
| `qualifiers` | Qualifiers a submitted value of this property may carry — see below. |

## Qualifiers

A property entry may declare `qualifiers`: other properties that can be
attached to *individual values* of this statement (not to the item as a
whole), the way Wikidata attaches e.g. "instrument" to one "performer"
value on a song. Each qualifier entry has the same shape as a trimmed-down
property entry — `pid` + `cardinality` (+ the same optional
`precisionHint`/`allowedValues`/`urlPatterns`) — and its `datatype`/
`labels` are enriched from the same directory `properties.json` as every
other property, by PID:

```jsonc
// schemas/song.json — excerpt
{
  "pid": "P26",                 // performer
  "cardinality": { "min": 1, "max": 1 },
  "qualifiers": [
    { "pid": "P45", "cardinality": { "min": 0, "max": null } }  // instrument
  ]
}
```

To attach qualifier values to one submitted value of `P26`, wrap it as
`{ value, qualifiers }` instead of a bare value — detected by the
presence of a `qualifiers` key (none of `wikibase-item`'s bare shapes use
that key, so a bare value is never mistaken for the wrapper):

```jsonc
"P26": [
  { "value": "Q100", "qualifiers": { "P45": ["Q200", "Q201"] } }
]
```

A value with no qualifiers can stay a bare value, exactly as before —
the wrapper is only needed where qualifiers are actually present. Each
declared qualifier's values are parsed with the same datatype-parser
registry a top-level value of that datatype would use (so a
`wikibase-item` qualifier also accepts `{ label: "..." }` search), with
cardinality enforced the same way. **Qualifier values cannot be inline-
created or `$ref`'d** (see `docs/resolver.md`) — this is deliberate, to
keep qualifier values out of the resolver's dependency graph entirely;
see DESIGN.md §13.

## Generic `$id`/`$ref`

A top-level (non-qualifier) value of *any* property, of *any* datatype,
can be tagged with a local `$id` for reuse elsewhere in the same payload,
and substituted back in via `$ref` — this used to be a `wikibase-item`-only
mechanic (for sharing one inline-created sub-item across properties) but
is now generic, detected by the resolver itself rather than by any one
datatype parser:

```jsonc
"P40": [{ "$id": "orcid1", "value": "0000-0001-2345-6789" }],
"P41": [{ "$ref": "orcid1" }]
```

`$id` composes with the `{ value, qualifiers }` wrapper above — a value
can carry both at once:

```jsonc
"P26": [
  { "$id": "perf1", "value": "Q100", "qualifiers": { "P45": ["Q200"] } }
]
```

`wikibase-item`'s inline creation (`{ create: {...} }`, including its own
local `$id`/`$ref` reuse for sharing one created sub-item across
properties) is unchanged and still works exactly as documented above — it
is simply the one case where the tagged `value` happens to be a `{ create
}` object instead of a plain value or a `{ label }` search. See
`docs/resolver.md` for the full mechanics (the `$id` registry, dependency
ordering, and why a same-node `$ref` needs no dependency edge).

## Implied statements

A schema may declare `impliedStatements` at its **root** (a sibling of
`properties`, not nested inside one): a list of entries describing a
statement the resolver adds automatically, as a second pass after the
whole creation tree succeeds (see `docs/resolver.md`). Each entry names
the statement's own `pid`, plus a `subjectRef` and a `valueRef` — each
either `"$self"` (the node this schema belongs to) or one of this
schema's own property pids (meaning "whichever node that property's
value resolves to on this node"):

```jsonc
// schemas/song.json — excerpt
{
  "properties": [
    {
      "pid": "P33",                    // part of
      "cardinality": { "min": 1, "max": 1 },
      "allowInlineCreation": true,
      "inlineSchema": "song"
    }
  ],
  "impliedStatements": [
    {
      "pid": "P46",                    // has part
      "subjectRef": "P33",             // the "part of" target (e.g. an album)
      "valueRef": "$self"              // this song
    }
  ]
}
```

For every node created under this schema, `subjectRef` and `valueRef` are
resolved against that node, and the resolver adds a `P46` ("has part")
statement on the `subjectRef` item (the album), with the `valueRef` item
(this song) as its value. Both resolve to *any* QID the named property
has, full stop — a node created in this same submission (inline
`{ create: {...} }` or an in-payload `$ref`) just as much as a bare
pre-existing QID/`{id}`/`{label}` reference:

- Linking a song to an *already-existing* album by typing its QID still
  gets that album tagged with "has part" back (`subjectRef` is the thing
  actually *mutated*, so this matters for correctness).
- An album's `impliedStatements` can likewise copy its own, already
  existing, performer onto every song it implies one onto — `valueRef` is
  only ever *read*, so there's no safety reason to restrict it to
  same-submission items the way `subjectRef`'s mutation target has to be
  (see "Why same-tree doesn't matter for `valueRef`" below).

When `subjectRef` names a pre-existing item rather than a tree node,
dry-run preview has nothing to attach the "would add this statement" info
to (no `PreviewNode` exists for an item outside the tree) — it's reported
separately, as a flat `impliedStatementsOnExistingItems: [{ qid, pid,
valueNodeId?, valueQid?, qualifiers? }]` array alongside `nodes`, rather
than nested under one of them. `valueRef` previews the same way either
way: `valueNodeId` when it resolves to a same-tree node not yet created,
`valueQid` when it resolves to a bare pre-existing reference instead.

It's declared once at the schema root rather than on the property that
happens to supply one endpoint, since neither endpoint need be "this
node" — a schema could just as well link two *other* properties' targets
together without `$self` appearing at all.

An entry may also carry `qualifiers`, each a `{ pid, valueRef }` pair
resolved against the same node, in one of two ways:

- A plain `valueRef` (`"$self"` or a property pid) resolves to another
  **same-tree** node's QID only — unlike `subjectRef`/`valueRef`
  themselves, a qualifier's plain ref stays scoped to this submission,
  since there's no concrete motivating case for relaxing it and staying
  conservative there costs nothing:

  ```jsonc
  { "pid": "P50", "valueRef": "P26" }  // e.g. a "performer" (P26), carried onto the implied statement
  ```

- A `"<pid>.<qualifierPid>"` ref instead *copies* whatever literal value
  `<qualifierPid>` already has, as a qualifier on `<pid>`'s own claim,
  straight onto the implied statement's qualifier — `<pid>` must be this
  entry's own `subjectRef` or `valueRef` (there must be exactly one claim
  to copy from). This is how the bundled `song` schema carries its "series
  ordinal" (P34) qualifier on "part of" (P33) over onto the reciprocal
  "has part" (P46) statement:

  ```jsonc
  // schemas/song.json — excerpt
  {
    "properties": [
      {
        "pid": "P33",
        "cardinality": { "min": 1, "max": 1 },
        "allowInlineCreation": true,
        "inlineSchema": "song",
        "qualifiers": [
          { "pid": "P34", "cardinality": { "min": 1, "max": 1 } }  // series ordinal
        ]
      }
    ],
    "impliedStatements": [
      {
        "pid": "P46",
        "subjectRef": "P33",
        "valueRef": "$self",
        "qualifiers": [
          { "pid": "P34", "valueRef": "P33.P34" }  // copies P33's own P34 value verbatim
        ]
      }
    ]
  }
  ```

Every pid the resolver writes a node's QID for — the implied statement's
own `pid`, and any qualifier whose `valueRef` is a plain ref rather than a
value-copying one — must have real datatype `wikibase-item` (per the
directory's `properties.json`); every plain `subjectRef`/`valueRef`/
qualifier-`valueRef` naming a property pid must be one this schema
actually declares, and a value-copying ref's `<qualifierPid>` must be a
qualifier that property actually declares. `loadSchemas()` rejects the
schema at load time otherwise, with a clear error naming the offending
pid or ref.

### Why same-tree doesn't matter for `valueRef`

The same-tree restriction exists for exactly one reason: so this feature
never silently edits an unrelated, already-existing wiki item as a side
effect of creating something else. That reason only ever applies to
`subjectRef`, since that's the one endpoint the resolver actually writes
*to*. `valueRef` only ever supplies a value — reading a pre-existing
item's QID to use as a value is no different from an ordinary property
value doing the same thing, so restricting it bought nothing except
making a real use case (an album's own `impliedStatements` copying its
own, already-existing, performer onto every song it creates — the album
schema's second `impliedStatements` entry) impossible, since an album's
performer is essentially always a pre-existing item, never one
inline-created in the very same submission. A qualifier's plain
`valueRef` keeps the restriction anyway, simply because nothing concrete
needs it relaxed yet — it's free to stay conservative there until
something does.

### Cardinality and the implied-statements second pass

Since the implied-statements pass runs strictly *after* the whole tree
has been created (see `docs/resolver.md`), it can never itself satisfy a
property's `cardinality.min` at creation time — a required property whose
only source of a value is an ancestor's `impliedStatements` entry would
otherwise make that property impossible to actually create. So when an
inline-created node's own property pid matches an `impliedStatements`
entry's `pid` whose `subjectRef` is the ancestor property that created
it, that pid's `cardinality.min` is waived for that one node — the web
form (`docs/web-form.md` "Inline item creation") relies on exactly this
to justify not even offering that field in its inline-create sub-form.

A top-level `GET /api/schemas` lists available schemas; `GET
/api/schemas/:id` returns one, for clients that want to build their own UI
or validate payloads client-side before posting.
