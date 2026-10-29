# Atlantic Commons Wikibase Item Importer — Design Document

## 1. Overview

This project is a service for creating new items on the Wikibase instance at
**https://atlanticcommons.ca**, driven by declarative **item schemas** written
in JSON. A schema describes which properties an item of a given "shape"
(e.g. Person, Organization, Place) should carry, what Wikibase datatype each
property expects, and how many values are allowed.

Given a schema, the service exposes two equivalent entry points to create an
item:

1. **A web form**, generated from the schema, that a logged-in wiki user
   fills out by hand.
2. **A JSON API endpoint** that accepts a payload shaped by the same schema,
   for scripted/bulk imports.

Both paths converge on the same validation, parsing, and item-creation
pipeline — the form is a UI over the API, not a separate code path.

### Goals

- One schema definition drives both the form and the API.
- Every Wikibase property datatype has a dedicated parser that knows how to
  validate, normalize, and serialize values of that type into a Wikibase
  `DataValue`/snak.
- External-identifier properties accept either a bare ID or a full URL
  (e.g. a paste from the browser address bar), and normalize to the ID.
- Properties whose datatype is `wikibase-item` accept either a reference to
  an **existing** item (QID) or an **inline JSON object** describing a new
  item to create (which is itself schema-validated and created first).
- The web form supports adding multiple values per property, since Wikibase
  statements are inherently repeatable.
- Authentication is via MediaWiki OAuth, so **any account on the target
  wiki** can use the service — there is no separate user database.
- A schema property can declare **qualifiers** other properties may attach
  to each of its values (e.g. "instrument" qualifying one "performer"
  value), resolved with the same datatype parsers as top-level values; see
  §4/§6.

### Non-goals (v1)

- Editing or deleting existing items (create-only).
- References on statements, and statement ranks other than `normal`
  (qualifiers *are* supported — see Goals above — just not these two
  siblings yet; see §13, Future Extensions).
- Lexeme/Sense/Form entities (items only).
- A SPA/client framework — the form is server-rendered with progressive
  enhancement; see §10.

---

## 2. Wikibase concepts used in this doc

| Term | Meaning |
|---|---|
| **Item** | An entity with a QID (e.g. `Q100`, a hypothetical "Dalhousie University" item on atlanticcommons.ca). What this service creates. |
| **Property** | An entity with a PID (e.g. `P10`, a hypothetical "instance of" property on atlanticcommons.ca) that defines a statement's predicate and has exactly one **datatype**. |
| **Datatype** | The kind of value a property accepts: `string`, `wikibase-item`, `external-id`, `quantity`, `time`, `url`, `monolingualtext`, `globe-coordinate`, `commonsMedia`, `math`, `geo-shape`, `tabular-data`, `musical-notation`, `wikibase-property`, `wikibase-lexeme`/`-sense`/`-form` (not used here). |
| **Statement/Claim** | A property + one or more values attached to an item. |
| **Snak** | The low-level (property, datatype, value) triple the Wikibase API expects inside `wbeditentity`/`wbcreateclaim` payloads. |
| **Formatter URL** | A property-level statement holding a URL template (`$1` placeholder) used to turn an external ID into a clickable link — and, inverted, to strip a pasted URL back down to an ID. Every Wikibase install assigns its own PID to this concept, so the service reads *which* PID carries it from config rather than assuming it matches another wiki's numbering. |
| **Formatter regex** | A property-level constraint statement describing the ID's valid shape; used to validate IDs. Also configured by PID rather than hard-coded, for the same reason. |

---

## 3. High-level architecture

```
                    ┌─────────────────────────────────────────┐
                    │              Express app                 │
                    │                                           │
   Browser ───HTML─▶│  Web routes  ─┐                           │
   (form UI)  ◀──────               │                           │
                    │               ▼                           │
                    │        Schema-driven form renderer         │
                    │               │ (POST → JSON payload)      │
                    │               ▼                           │
   API client ─────▶│  API routes  ─────────▶ Validation/Resolver│
   (JSON payload)   │                              │             │
                    │                              ▼             │
                    │                    Datatype Parser Registry│
                    │                              │             │
                    │                              ▼             │
                    │                  Recursive Item Resolver   │
                    │               (creates inline sub-items    │
                    │                depth-first, then parent)   │
                    │                              │             │
                    │                              ▼             │
                    │                     Wikibase API Client    │
                    │            (wbeditentity, wbsearchentities,│
                    │             property metadata, OAuth-signed)│
                    └───────────────┬───────────────────────────┘
                                    │ HTTPS
                                    ▼
                    https://atlanticcommons.ca/w/api.php
```

Core modules:

- **Schema module** — loads, validates, and caches item schemas (JSON files
  on disk for v1; could move to a DB-backed registry later).
- **Datatype parser registry** — one parser per Wikibase datatype.
- **Resolver** — walks a submission against a schema, resolves/creates
  nested items, and assembles the final `wbeditentity` payload.
- **Wikibase API client** — thin wrapper around the MediaWiki/Wikibase
  action API, with OAuth-signed requests performed as the logged-in user.
- **Auth module** — MediaWiki OAuth 2.0 login, token storage, session
  middleware.
- **Web routes** — render schema-driven forms and handle form submission by
  converting `multipart/form-data`/`urlencoded` bodies into the same JSON
  shape the API expects, then calling the same resolver.
- **API routes** — accept the JSON payload directly.

---

## 4. Item Schema format

An item schema is a JSON document describing one "shape" of item. It is NOT
a ShEx EntitySchema (the `M`-prefixed pages on-wiki) — it's a simpler,
form/API-oriented descriptor purpose-built for this tool. A future
extension could *generate* one from an EntitySchema (see §13).

```jsonc
// schemas/person.json
// Note: all PIDs/QIDs below are illustrative placeholders for
// atlanticcommons.ca. They are assigned independently of any other
// Wikibase install and must be looked up/configured per deployment,
// not assumed from another wiki's numbering.
{
  "id": "person",
  "label": "Person",
  "description": "A human being, with basic biographical statements.",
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
PIDs in §5.2 — see `config.wikibasePids`), not something every schema
author should have to know or repeat.

Key fields per property entry:

| Field | Purpose |
|---|---|
| `pid` | The Wikibase property ID. Its `datatype` and `labels` are looked up from the directory's `properties.json`, not declared here (see above). |
| `cardinality.min`/`max` | Drives both form validation (required / "add another") and API validation. `max: null` = unbounded. |
| `allowInlineCreation` + `inlineSchema` | Only meaningful for `wikibase-item` properties. Permits the value to be an inline object instead of a QID reference, validated against the named schema. |
| `allowedValues` | Optional soft constraint used for autocomplete suggestions (e.g. restrict `wbsearchentities` results to instances of a class); not strictly enforced unless `strict: true` is set. |
| `default` / `hidden` | Pre-filled values not exposed as form inputs, for cases other than "instance of" (which is handled by the top-level `instanceOf` field instead, see above). |
| `qualifiers` | Qualifiers a submitted value of this property may carry — see below. |

### Qualifiers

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
created or `$ref`'d** (§6) — this is deliberate, to keep qualifier values
out of the resolver's dependency graph entirely; see §13.

A top-level `GET /api/schemas` lists available schemas; `GET
/api/schemas/:id` returns one, for clients that want to build their own UI
or validate payloads client-side before posting.

---

## 5. Datatype parser framework

Every Wikibase datatype has a dedicated parser implementing a common
interface. This is the extensibility seam: adding support for a new
datatype means adding one file.

```ts
// src/datatypes/types.ts
export interface ParseContext {
  pid: string;
  wikibase: WikibaseApiClient;   // for lookups (property metadata, search, etc.)
}

export interface ParsedValue {
  snakType: 'value' | 'somevalue' | 'novalue';
  dataValue?: {
    type: string;       // Wikibase DataValue type, e.g. "string", "wikibase-entityid", "time"
    value: unknown;
  };
}

export interface DatatypeParser {
  datatype: string;                          // e.g. "external-id"
  formInputType: 'text' | 'select' | 'date' | 'number' | 'coordinate' | 'file' | 'item-picker';
  multiline?: boolean;

  /** Validate + normalize raw user/API input (string, number, or object) into a ParsedValue. */
  parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue>;

  /** Inverse, for pre-filling a form or showing a human-readable preview. */
  format(value: ParsedValue, ctx: ParseContext): Promise<string>;
}
```

A registry maps `datatype -> DatatypeParser`:

```ts
// src/datatypes/registry.ts
export const parserRegistry: Record<string, DatatypeParser> = {
  string: stringParser,
  monolingualtext: monolingualTextParser,
  url: urlParser,
  'external-id': externalIdParser,
  'wikibase-item': wikibaseItemParser,
  'wikibase-property': wikibasePropertyParser,
  quantity: quantityParser,
  time: timeParser,
  'globe-coordinate': globeCoordinateParser,
  commonsMedia: commonsMediaParser,
  math: mathParser,
  'geo-shape': geoShapeParser,
  'tabular-data': tabularDataParser,
  'musical-notation': musicalNotationParser,
};
```

### 5.1 Notable parsers

**`string` / `monolingualtext`** — straightforward; `monolingualtext`
additionally requires/accepts a language code (defaults to the schema's
primary language or a per-value override).

**`time`** — accepts ISO-8601-ish input (`"1990-05-12"`, `"1990"`, `"1990-05"`)
from the form, and either that or a raw Wikibase time object from the API
path. Infers Wikibase precision (9=year … 11=day) from the input's
granularity unless `precisionHint` on the schema overrides it. Produces
`{"time": "+1990-05-12T00:00:00Z", "precision": 11, "calendarmodel": "https://atlanticcommons.ca/entity/Q1", ...}`
(`Q1` here being atlanticcommons.ca's own Gregorian calendar item — every
Wikibase install has one, under its own local QID).

**`quantity`** — accepts `"42"`, `42`, or `{"amount": 42, "unit": "Q70"}`
(`Q70` being, say, atlanticcommons.ca's "kilometre" item); defaults `unit`
to `1` (dimensionless) when omitted.

**`globe-coordinate`** — accepts `"lat,lon"` strings or `{lat, lon,
precision?}` objects.

**`external-id`** — see §5.2, the property with the most special-casing.

**`wikibase-item`** — see §5.3, the other property with special-casing
(inline creation).

**`wikibase-property`** — same shape as `wikibase-item` but resolves/
validates against property entities (PIDs) instead of items; inline
creation is not offered (creating new properties is out of scope — it
requires wiki-admin rights atlanticcommons.ca reserves separately).

### 5.2 External-id: accepting both IDs and URLs

External-id properties (ORCID, VIAF, ISNI, GitHub username, etc.) are the
one place users most often paste a URL instead of a bare ID. The parser:

1. Receives raw input, e.g. `"https://orcid.org/0000-0001-2345-6789"` or
   `"0000-0001-2345-6789"`.
2. Looks up the property's **formatter URL** (the formatter-URL statement
   on the property entity — e.g. `https://orcid.org/$1` for atlanticcommons.ca's
   ORCID iD property — via the Wikibase API, using the formatter-URL PID
   configured for this install; cached per property for the process
   lifetime, TTL-refreshed — see `src/wikibase/propertyMetadata.ts`).
3. If the input looks like a URL (`/^https?:\/\//`):
   - Build a regex from the formatter URL by escaping it and replacing
     `$1` with a capture group, then match the input against it.
   - If it matches, extract the ID from the capture group.
   - If the formatter URL doesn't match but the input is still a URL, fall
     back to a small table of well-known per-property URL patterns
     (configurable in the schema as `urlPatterns: ["https?://orcid\\.org/(.+)"]`)
     for cases where the formatter URL on-wiki is stale or uses unusual
     templating.
   - If nothing matches, reject with a descriptive error ("couldn't
     extract an ORCID iD from that URL — paste just the ID instead").
4. If the input is not URL-shaped, treat it as a bare ID directly.
5. Validate the resulting ID against the property's **format constraint**
   regex (read from the format-as-a-regular-expression constraint
   statement on the property, via the configured constraint PID, if
   present) and reject with a precise error if it fails.
6. Store the normalized bare ID as the `external-id` DataValue — Wikibase
   itself renders it back out as a link using the formatter URL, so the
   stored value is always the ID, never the URL.

```ts
// src/datatypes/externalId.ts (sketch)
async function parse(raw: unknown, ctx: ParseContext) {
  const input = String(raw).trim();
  const meta = await ctx.wikibase.getPropertyMetadata(ctx.pid); // cached
  let id = input;
  if (/^https?:\/\//i.test(input)) {
    id = extractIdFromUrl(input, meta.formatterUrl, meta.extraUrlPatterns)
      ?? fail(`Could not extract an ID from "${input}" for ${meta.label}.`);
  }
  if (meta.formatRegex && !new RegExp(meta.formatRegex).test(id)) {
    fail(`"${id}" doesn't match the expected format for ${meta.label}.`);
  }
  return { snakType: 'value', dataValue: { type: 'string', value: id } };
}
```

### 5.3 `wikibase-item`: existing reference or inline creation

Input shapes accepted for a `wikibase-item`-typed field:

```jsonc
// 1. Existing item by QID (string shorthand)
"Q100"

// 2. Existing item by QID (explicit object)
{ "id": "Q100" }

// 3. Existing item resolved by search label (form convenience; resolved via
//    wbsearchentities, must disambiguate to exactly one hit or the request fails)
{ "label": "Alexander Graham Bell" }

// 4. Inline creation — only if the schema property sets allowInlineCreation: true
{
  "create": {
    "schema": "organization",      // must match property's inlineSchema, or be omitted to use the default
    "labels": { "en": "Bedford Institute of Oceanography" },
    "properties": {
      "P23": ["Q50"]
    }
  }
}
```

The new item's "instance of" statement comes from the `organization`
schema's own top-level `instanceOf`, the same as if it had been created
directly via `POST /api/items` with `"schema": "organization"` — inline
creation doesn't get a separate code path for that.

The parser itself only *validates shape* (is this a QID string, a `{id}`,
a `{label}`, or a `{create}` object, and — for `{create}` — does the
referenced schema exist and is `allowInlineCreation` true for this
property?). It does **not** perform creation; that's the resolver's job
(§6), because creation must happen in dependency order and be visible to
sibling resolutions (e.g. two properties both referencing the same inline
object by a local `$ref`-style key, or needing to roll back on partial
failure).

The parser's output for an unresolved inline object is a placeholder
(`{ snakType: 'pending-create', createSpec: {...} }`) that the resolver
replaces with a concrete `{ snakType: 'value', dataValue: { type:
'wikibase-entityid', value: { id: 'Q<new>' } } }` once the sub-item is
created.

---

## 6. Recursive item resolution & creation

The resolver (`src/resolver/itemResolver.ts`) is the orchestrator that
turns a validated submission tree into actual Wikibase edits.

### Algorithm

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

### Shared inline references

To let one inline sub-item be referenced from two properties (e.g. "buried
at" and "founded by" both pointing at the same new org), inline `{create}`
objects may carry a local `$id`:

```jsonc
"properties": {
  "P18": { "create": { "$id": "org1", "schema": "organization", "labels": {"en": "Bedford Institute of Oceanography"} } },
  "P19": { "$ref": "org1" }
}
```

The resolver creates `org1` once and substitutes its QID at every `$ref`
site.

### Qualifiers

A property's declared `qualifiers` (§4) attach to one specific *value* of
that property, not the item as a whole — so they're parsed alongside that
value, as part of step 1 above, not as a separate pass:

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
   than accepted — qualifiers never gain a `dependsOn` edge or
   participate in the dependency graph at all (step 2 above is
   unaffected by anything under `qualifiers`). A `{ label: "..." }`
   qualifier value *is* accepted, resolved via the same deferred
   `wbsearchentities` lookup a top-level `{label}` value gets (see
   dry-run mode, below).
3. At claim-build time, a value's qualifiers become that claim's
   `qualifiers` map and `qualifiers-order` array, in the Wikibase
   `wbeditentity` claim shape — e.g. the wrapper example in §4 becomes:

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
   bare value, per §4.

### Dry-run / preview mode

`POST /api/items/preview` runs steps 1–3 only (full validation, no API
calls) and returns the fully-resolved-as-far-as-possible claim tree plus
a human-readable summary ("will create 1 new Organization 'Bedford
Institute of Oceanography' and 1 Person 'Jane Doe' referencing it"), so
both the form and API clients can
show a confirmation step before committing writes.

"No API calls" is taken literally: two checks that *do* require a live
read are therefore deferred to the real `POST /api/items` path and never
attempted during preview —

- the live property-datatype double-check against the wiki (§4), and
- resolving a `{ label: "..." }` value to a QID via `wbsearchentities`
  (§5.3).

A preview response reflects this by listing any still-pending `{label}`
searches on the relevant node rather than resolving them, and by not
re-verifying datatypes it can't check without a request. Both checks run
at the very start of creating each node for real, so a bad property
datatype or an ambiguous label still fails before anything is written for
that node (though earlier nodes in the same request may have already
been created — see partial-failure handling above).

---

## 7. Authentication: MediaWiki OAuth

Because any account on atlanticcommons.ca should be able to use the tool,
and edits must be attributable to the real editing user (not a shared
bot account), the service registers as an **OAuth 2.0 consumer** against
the wiki's `Extension:OAuth`.

### Flow

1. User hits `GET /auth/login`.
2. Service redirects to
   `https://atlanticcommons.ca/w/rest.php/oauth2/authorize?response_type=code&client_id=...&redirect_uri=...`.
3. User approves the grant on-wiki (first time only; MediaWiki remembers
   subsequent approvals per consumer).
4. Wiki redirects back to `GET /auth/callback?code=...`.
5. Service exchanges the code for an access + refresh token at
   `/w/rest.php/oauth2/access_token`.
6. Service calls `/w/rest.php/oauth2/resource/profile` to learn the
   username, and stores the token pair **server-side**, keyed by an
   opaque session ID in an `httpOnly`, `Secure`, `SameSite=Lax` cookie
   (via `express-session`, backed by an encrypted store — Redis in
   production, in-memory for local dev).
7. All subsequent Wikibase API calls for that session (including the
   actual `wbeditentity`/`wbcreateclaim` writes) are made with that user's
   access token in the `Authorization: Bearer` header, so edits land
   under their own account with full attribution and their own edit
   permissions/blocks respected by the wiki itself.
8. Access tokens are refreshed transparently using the refresh token;
   if refresh fails the user is bounced back to `/auth/login`.

If the installation only has the older **OAuth 1.0a** extension enabled
instead of OAuth 2.0, the same module swaps in a 1.0a three-legged flow
(`initiate` → on-wiki authorize → `token`) using `oauth-1.0a` + request
signing instead of bearer tokens; the rest of the app is agnostic to
which flavor is in use since both resolve to "a signed HTTP client acting
as user X," exposed as the same `WikibaseApiClient` interface.

### Why not a shared bot account (by default)

A single bot account would require every user to be pre-approved and
would attribute all imports to one identity, losing per-user accountability
and bypassing the wiki's own block/rights model. OAuth-per-user keeps
Wikibase's own permissions and edit history authoritative, which is why
it's the default.

### Auth mode selection: OAuth-per-user vs. a configured bot

In practice there's also a legitimate non-interactive/service use case —
scripted bulk imports with no browser available to complete an OAuth
grant. Rather than force every such script to proxy through a human's
session, the service supports a second, explicitly-configured mode:

| `WIKIBASE_AUTH_MODE` | Identity used for every Wikibase write | When to use it |
|---|---|---|
| `oauth` (default) | Whichever user completed `/auth/login`; access token read from their session | The web form, and any interactive API client |
| `bot` | A single shared account, logged in via **`Special:BotPasswords`** (`WIKIBASE_BOT_USERNAME`/`WIKIBASE_BOT_PASSWORD`) | Non-interactive/service callers of `POST /api/items*` (cron jobs, bulk-import scripts) |

Both modes are exposed behind the same `WikibaseAuthenticator` interface
(`src/wikibase/authenticator.ts`), so `WikibaseApiClient.createItem()`
doesn't need to know which one is active:

- `OAuthAuthenticator` attaches the session's access token as
  `Authorization: Bearer <token>` on every request.
- `BotPasswordAuthenticator` performs the classic MediaWiki bot-password
  login dance (`action=query&meta=tokens&type=login` → `action=login` with
  `lgname`/`lgpassword`/`lgtoken`) once, keeps the resulting session cookie
  in memory, and reuses it (re-logging in transparently if a request ever
  fails auth) — CSRF tokens for the actual edit are fetched the same way
  regardless of which authenticator is active.

`src/wikibase/authenticatorFactory.ts` is where `config.authMode` is read
and the right authenticator is constructed per-request (`oauth`) or once
and shared (`bot`); `requireAuth`/`attachUser`
(`src/auth/middleware.ts`) attach a `{ username, mode }` to `req.user`
either way, so downstream code (e.g. the "logged in as" display, or an
edit summary) doesn't need to branch on the mode either.

In `bot` mode there is still no per-user Wikibase-side distinction — every
edit lands under the one bot account — so it should only be enabled for
deployments that specifically want unattended/service writes and accept
that trade-off; it does not require the human caller to have logged in
via `/auth/login` at all (`requireAuth` always resolves to the bot
identity in this mode).

---

## 8. API design

All endpoints require an authenticated session (`401` otherwise) except
schema listing, which is read-only metadata.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/schemas` | List available item schemas (id, label, description). |
| `GET` | `/api/schemas/:id` | Full schema document. |
| `GET` | `/api/schemas/:id/form` | Form-rendering config derived from the schema (input types, options, i18n labels) — lets non-HTML clients build their own UI. |
| `GET` | `/api/search-items?q=&instanceOf=` | Proxy to `wbsearchentities`, for autocomplete on `wikibase-item` fields; `instanceOf` applies the schema's `allowedValues` hint. |
| `POST` | `/api/items/preview` | Dry-run validate + resolve a payload; no writes. Returns resolved claim tree + any validation errors, keyed by JSON-pointer-ish path for field-level display. |
| `POST` | `/api/items` | Validate, resolve, and create. Returns `{ created: [{ qid, labels }, ...], root: qid }`. |
| `GET` | `/auth/login`, `/auth/callback`, `POST /auth/logout` | OAuth flow (§7). |
| `GET` | `/api/me` | Current authenticated username, for the form's "logged in as" display. |

### Request payload shape (`POST /api/items`)

```jsonc
{
  "schema": "person",
  "labels": { "en": "Jane Doe", "fr-ca": "Jane Doe" },
  "descriptions": { "en": "marine biologist" },
  "properties": {
    "P22": ["1990-05-12"],
    "P15": ["Q31"],
    "P40": ["https://orcid.org/0000-0001-2345-6789"],
    "P18": [
      { "id": "Q100" },
      { "create": { "schema": "organization", "labels": { "en": "Fundy Research Co." } } }
    ]
  }
}
```

Every property value is always an **array**, even for single-valued
properties — this keeps the payload shape uniform between the form (which
always supports "add another value") and the API, and matches
Wikibase's own statement-group model. Any individual value can instead be
a `{ value, qualifiers }` wrapper if that property declares qualifiers
(§4/§6) — e.g. `"P26": [{ "value": "Q100", "qualifiers": { "P45": ["Q200"] } }]`.

### Validation error response shape

```jsonc
{
  "error": "validation_failed",
  "fields": [
    { "path": "properties.P22[0]", "message": "\"May 1990\" is not a recognized date." },
    { "path": "properties.P40[0]", "message": "Could not extract an ORCID iD from that URL." }
  ]
}
```

---

## 9. Web form

The form is **server-rendered** (templating via `eta`) directly
from the same schema JSON consumed by the API — there is no separate form
definition to keep in sync.

### Routes (`src/routes/web/formRoutes.ts`)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` | Lists registered schemas (id, label, description) with a link to each one's form. |
| `GET` | `/items/new/:schemaId` | Renders the create-item form for one schema. `404`s for an unknown schema id. |
| `POST` | `/items/new/:schemaId` | No-JS fallback (see below): builds the `POST /api/items` payload server-side from the form-encoded body and forwards it, via this same app's own base URL, to `POST /api/items`, then renders the result (or relays a validation-error response) as HTML. |

`createFormRouter(registry: SchemaRegistry): Router` is mounted at `/` in
`src/app.ts`, alongside `express.static` serving `public/`.

- For each schema property, the renderer picks a form control from the
  registered datatype parser's `formInputType` (text / select+autocomplete /
  date / number / lat-lon pair / file-upload-or-URL / nested item-picker).
  **If no parser is registered yet for a property's datatype** (e.g.
  `time`, `quantity`, `monolingualtext` as of this writing — separate,
  independently-landing modules), the renderer falls back to a plain text
  input rather than erroring, so the form stays usable while other
  datatype modules land independently.
- **Multi-value support, driven by `cardinality`**: every property's
  value is always submitted/posted as an array (matching §8's payload
  shape), but the *input widget* depends on `cardinality.max`:
  - `cardinality.max === 1` → a single input, no repeat controls.
  - `cardinality.max === null` or `> 1` → a repeating group: the server
    renders `Math.min(max(cardinality.min, 1), cardinality.max ?? ∞)`
    empty slots up front — just enough to satisfy the minimum (floored at
    1 so there's always a box to type into), not padded to 2 "in case you
    want more" — plus a `<template>` block and a "+ Add another value"
    button. A small vanilla-JS progressive-enhancement script
    (`public/js/repeatable-field.js`) clones the `<template>` on click to
    add more slots, and lets a slot be removed again. With JS disabled,
    the pre-rendered slots still work via a plain form POST; there's just
    no way to add a second/third value without reloading with more
    pre-rendered slots.
- **Item-reference fields** (`wikibase-item`) will render as an
  autocomplete box (hitting `/api/search-items`) with a toggle to switch
  to "create new" mode, once the `wikibase-item` datatype parser exists;
  until then they render as the plain-text fallback above (e.g. type a
  bare QID like `Q100`).
- **UI language switcher (English / Canadian French)**: distinct from a
  schema's `labelLanguages` (which languages the *item being created* gets
  a label/description in) and from a property's bilingual `labels` in
  `properties.json` (§4) — this is which language the form's own fixed
  chrome (headings, button text, legends, error/result messages) renders
  in. The chosen language is **client-side state, stored in the browser's
  `localStorage`** (`atlanticCommonsUiLang`), not a URL param or server
  session — so switching never navigates/reloads, and the preference
  isn't tied to one link.
  - **Server-rendered initial guess**: every form route still renders
    once in a language picked server-side, via `resolveAcceptLanguage()`
    reading the request's `Accept-Language` header (defaulting to
    English if absent/unparseable; any French tag maps to `fr-ca`, the
    only French variant this project supports). This is what a client
    with JS disabled, or a first-ever visit before anything is in
    `localStorage`, actually sees — there is no other way to localize
    the page for those cases, since the server cannot read
    `localStorage`.
  - **Client-side take-over**: `public/js/lang-switch.js` runs on every
    page load. It reads `localStorage`; if a stored preference exists it
    applies that language (re-rendering the page's text in place,
    overriding the server's guess if they differ); if not, it detects
    `navigator.language`/`navigator.languages`, applies the best-matching
    supported language, and stores that as the preference for next time.
    Clicking an EN/FR button in the `.lang-switch` nav calls the same
    apply-and-store logic directly — no navigation.
  - **How the swap works without a server round trip**: every page embeds
    the full bilingual chrome dictionary as `window.__I18N__ = {...}`
    (`ALL_STRINGS` from `src/i18n/translations.ts`, the same data `t()`
    uses server-side). Every translatable chrome element carries
    `data-i18n="<key>"` (and `data-i18n-vars='{"...": "..."}'` for the
    handful with interpolated values, e.g. the page heading's `{schema}`
    name); the script looks up `window.__I18N__[key][lang]` and sets that
    element's `textContent`. Each property's own bilingual label (not
    part of the static dictionary — it's per-schema data) is embedded the
    same way via `data-label-en`/`data-label-fr-ca` attributes directly on
    its legend span, so e.g. switching to `fr-ca` turns "performer (P26)"
    into "interprète (P26)" exactly like the chrome does.
  - Schema-level `label`/`description` (e.g. "Song") are not bilingual
    yet and are unaffected by this switch — see §13.
- On submit, a second progressive-enhancement script
  (`public/js/form-submit.js`) intercepts the form, serializes it into the
  same JSON shape `POST /api/items` expects (§8 — bracket-notation field
  names like `properties[P33][]` and `labels[en]` are parsed back into a
  nested object, arrays are trimmed of empty slots), and calls
  `POST /api/items` directly via `fetch`. **Without JS**, the form instead
  does a plain POST to this module's own `POST /items/new/:schemaId`,
  which builds the identical JSON object server-side and forwards it (via
  Node's native `fetch`) to this same app's `POST /api/items` — it does
  not reimplement that route's logic.
- A **preview step** (calling `/api/items/preview`) is planned but not yet
  wired into the form; see §12/§13. Today the form goes straight to
  create.
- **CSRF protection**: a random token is stored in the existing
  session (`req.session.csrfToken` — sessions are already cookie-backed
  per §7/§11) the first time a form is rendered, embedded as a hidden
  `_csrf` field, and compared against the session's copy on
  `POST /items/new/:schemaId`; a missing/mismatched token is rejected with
  `403` before anything is forwarded to `/api/items`. This is the
  practical form of "double-submit cookie" available here: rather than a
  second, independent cookie, the existing session cookie *is* the
  server-held half of the pair, and the form field is the submitted half.

See `docs/web-form.md` for implementation detail (field-naming
convention, payload-building function, test strategy).

---

## 10. Tech stack & project layout

- **Runtime**: Node.js (LTS), TypeScript, strict mode.
- **Framework**: Express.
- **Templating**: `eta` (lightweight, TS-friendly) for the server-rendered
  form.
- **Browser-side progressive enhancement**: hand-authored plain
  JavaScript under `public/js/` (not compiled from TypeScript) — the
  project has no browser bundler/build step, `tsc`'s `rootDir`/`outDir`
  only cover `src/`, and the scripts involved are small enough (clone a
  `<template>`; serialize a `<form>` to JSON and `fetch` it) that
  hand-written ES5-ish JS is simpler than introducing a bundler just for
  two files. Revisit if `public/js/` grows enough to want real typechecking.
- **OAuth**: a small internal client against MediaWiki's OAuth 2.0 REST
  endpoints (no heavy framework dependency needed — just `fetch` + token
  storage), falling back to `oauth-1.0a` if the wiki is on legacy OAuth.
- **Session store**: `express-session` + `connect-redis` in production,
  memory store in dev.
- **Validation**: hand-rolled per-datatype parsers (§5) plus a lightweight
  schema-shape validator (`zod`) for the item-schema JSON files themselves
  and for top-level request shape (schema id present, labels object,
  etc.) before datatype-level parsing kicks in.
- **HTTP client to Wikibase**: native `fetch` (Node 18+), wrapped in
  `WikibaseApiClient`.
- **Testing**: `vitest` + `supertest` for route/integration tests; parser
  unit tests per datatype with recorded fixture responses for property
  metadata lookups (no live network calls in CI).

```
atlantic_commons_imports/
├── src/
│   ├── app.ts                     Express app wiring
│   ├── server.ts                  entrypoint
│   ├── config.ts                  env/config loading
│   ├── auth/
│   │   ├── oauthClient.ts
│   │   ├── sessionStore.ts
│   │   └── middleware.ts          requireAuth, attachUser
│   ├── schema/
│   │   ├── loadSchemas.ts
│   │   ├── schemaTypes.ts
│   │   └── schemas/*.json         item schema definitions
│   ├── i18n/
│   │   └── translations.ts        bilingual chrome strings + t()/ALL_STRINGS (§9)
│   ├── datatypes/
│   │   ├── types.ts
│   │   ├── registry.ts
│   │   ├── string.ts
│   │   ├── monolingualText.ts
│   │   ├── externalId.ts
│   │   ├── wikibaseItem.ts
│   │   ├── wikibaseProperty.ts
│   │   ├── quantity.ts
│   │   ├── time.ts
│   │   ├── globeCoordinate.ts
│   │   ├── url.ts
│   │   └── ... (one per remaining datatype)
│   ├── resolver/
│   │   ├── itemResolver.ts
│   │   └── dependencyGraph.ts
│   ├── wikibase/
│   │   ├── apiClient.ts           wbeditentity, wbsearchentities, wbgetentities
│   │   │                          (property-metadata cache lives here, not a
│   │   │                          separate file — see docs/wikibase-api-client.md)
│   │   ├── authenticator.ts       WikibaseAuthenticator: OAuthAuthenticator,
│   │   │                          BotPasswordAuthenticator (§7)
│   │   └── authenticatorFactory.ts  picks one per config.authMode/request
│   ├── routes/
│   │   ├── api/
│   │   │   ├── schemas.ts
│   │   │   ├── items.ts
│   │   │   └── search.ts
│   │   ├── web/
│   │   │   └── formRoutes.ts
│   │   └── auth.ts
│   └── views/
│       ├── index.eta
│       ├── form.eta
│       ├── result.eta
│       └── error.eta
├── public/
│   ├── css/form.css
│   └── js/
│       ├── repeatable-field.js    repeat/remove a <template> value slot
│       ├── form-submit.js         serialize form -> POST /api/items via fetch
│       └── lang-switch.js         apply/store the UI language from localStorage (§9)
├── test/
├── DESIGN.md
├── package.json
└── tsconfig.json
```

---

## 11. Security considerations

- **Token custody**: OAuth access/refresh tokens never reach the browser;
  they live server-side keyed by session ID.
- **SSRF guard on formatter URLs**: property metadata (including
  formatter URLs) comes from the trusted wiki itself via the API, not from
  user input, so there's no user-controlled URL fetching — the "URL →
  ID" extraction is pure regex matching against a string, never an actual
  HTTP request to the pasted URL.
- **CSRF**: double-submit token on all state-changing form POSTs; the
  JSON API additionally requires the session cookie (not bearer-token
  accessible cross-site) plus a custom header (`X-Requested-With`) to
  defeat simple CSRF via `<form>` POST to the JSON endpoint.
- **Rate limiting**: per-session limits on `/api/items` creation to avoid
  runaway scripted abuse by a compromised/misbehaving client.
- **Input size limits**: cap payload depth/size for inline-creation trees
  to prevent pathological nested-creation requests.
- **Respect wiki permissions**: since writes are performed as the actual
  OAuth user, Wikibase itself enforces blocks/rights — the service does
  not need (and should not implement) its own authorization beyond "is
  there a valid session."

---

## 12. Open questions

- Should inline-created sub-items be tagged (e.g. an edit summary suffix
  "via atlanticcommons-importer") for auditability? Recommended: yes,
  via the `summary` parameter on every `wbeditentity` call.
- Should the preview step be mandatory (no direct create without a
  preview round-trip) for the API path, or opt-in via a `?skipPreview=true`
  flag for trusted bulk-import scripts? Leaning towards opt-in skip,
  default preview-recommended-but-not-enforced for the API, enforced for
  the web form.
- Multi-language label/description coverage per schema (`labelLanguages`)
  — fixed list vs. letting users add arbitrary language codes in the
  form. v1 ships with a fixed list per schema.

---

## 13. Future extensions

- References on statements (qualifiers are supported — §4/§6 — references
  are not yet).
- Statement ranks other than `normal` (preferred/deprecated).
- Qualifier support in the web form — today qualifiers are API/schema-only
  (§4/§6); the form has no UI yet for attaching a qualifier to a value.
- Inline item creation (`{ create: {...} }`) and `$ref` for *qualifier*
  values — deliberately out of scope for qualifiers in v1 to avoid
  pulling qualifier values into the dependency graph (§6); only plain
  values and `{ label }` search are supported there today.
- Generating item schemas automatically from on-wiki EntitySchema (ShEx)
  pages, so schema authors don't maintain two definitions.
- Lexeme/Sense/Form support.
- Batch/CSV import mode layered on top of the same resolver (one row per
  item, same schema-driven validation).
- Undo/"created in error" helper that walks a creation result and offers
  one-click deletion requests (still performed as the user, respecting
  their actual delete rights).
- Bilingual (`en`/`fr-ca`) `label`/`description` on `ItemSchema` itself,
  mirroring what `properties.json` already does for property labels (§4)
  — so a schema's own display name (e.g. "Song"/"Chanson") follows the
  UI language switcher (§9) too, instead of staying English-only.
