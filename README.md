# Atlantic Commons Wikibase Item Importer

A schema-driven web form and JSON API for creating new items on the
Wikibase instance at **https://atlanticcommons.ca** — without anyone
having to hand-write `wbeditentity` payloads or learn the raw Wikibase
API to contribute data.

This README covers the *why* behind the project and its trickier
features (inline item creation, implied statements, `$id`/`$ref` value
reuse, qualifiers); for authoritative *implementation* detail see
[`DESIGN.md`](./DESIGN.md) and the module docs under [`docs/`](./docs),
linked throughout below.

## Why this exists

Atlantic Commons is a Wikibase instance, which means contributing
structured data to it means creating items and statements through the
MediaWiki/Wikibase action API — a low-level, verbose interface with no
built-in notion of "this kind of thing (a person, a song, an album) is
supposed to look like this." Two consequences of that, specifically,
motivated this project:

- **Every contributor had to rediscover the right shape by hand.**
  Which properties does a "song" item need? What datatype does
  "performer" expect — a QID, a string? Is "instrument" an independent
  statement or something attached to one specific performer? Without a
  schema, every contributor (or script) either copies an existing item
  and hopes it's a good template, or gets it wrong.
- **Real-world data arrives nested, but the API only creates one item
  at a time.** Importing a song whose album, performers, and labels
  don't exist yet on-wiki means creating several items *in the right
  order* and wiring their QIDs together by hand — tedious and
  error-prone to do manually, and exactly the kind of bookkeeping a tool
  should do instead.

So this project defines a lightweight, JSON **item schema** format (not
the on-wiki ShEx `EntitySchema`s — see [§4](./DESIGN.md#4-item-schema-format) —
deliberately simpler and form/API-oriented) describing one "shape" of
item: which properties it has, their datatypes and cardinality, and how
they relate to each other. One schema then drives *both*:

1. **A web form**, server-rendered directly from the schema, for a
   logged-in wiki user to fill out by hand.
2. **A JSON API**, accepting a payload shaped by that same schema, for
   scripted/bulk imports.

Both converge on the same validation → resolve → create pipeline — the
form is a UI over the API, not a parallel implementation (see
[§3](./DESIGN.md#3-high-level-architecture)).

## How a submission becomes a wiki edit

```
Browser (form)  ──┐
                   ├──▶  JSON payload  ──▶  Datatype parsers  ──▶  Resolver  ──▶  Wikibase API
API client     ──┘        { schema,        (one per Wikibase       (creates         (OAuth-signed
                           labels,          datatype — validates    nested items     wbeditentity,
                           properties }     + normalizes a raw      leaves-first,     as the real
                                            value into a Wikibase   wires QIDs        logged-in user)
                                            snak)                   together)
```

- **[Datatype parsers](./docs/datatype-parsers.md)** (`src/datatypes/*`)
  — one per Wikibase datatype (`string`, `time`, `wikibase-item`,
  `external-id`, …) behind a common `parse()`/`format()` interface. This
  is the extensibility seam: supporting a new datatype means adding one
  file and registering it. `external-id` understands both a bare ID and
  a pasted URL (resolved against the property's own formatter URL);
  `wikibase-item` is the richest one — see below.
- **[The resolver](./docs/resolver.md)** (`src/resolver/itemResolver.ts`)
  — the orchestrator. Validates a submission against its schema,
  flattens any inline item-creation into a dependency graph, creates
  leaves first so a child's QID exists before its parent references it,
  and (new in this codebase) runs a second pass afterward to add any
  schema-declared *implied statements*. See "Why schemas can create more
  than one item at once" below for the two features that make this
  genuinely useful rather than a thin wrapper.
- **[The Wikibase API client](./docs/wikibase-api-client.md)**
  (`src/wikibase/apiClient.ts`) — thin `fetch`-based wrapper over
  `wbeditentity`/`wbsearchentities`/property-metadata lookups,
  OAuth-signed so every write is attributed to the real logged-in user
  (see "Authentication" below) — never a shared service identity by
  default.

## Why schemas can create more than one item at once

Real import data is rarely flat. A song references an album; an album
has several songs and a performer; a person has an employer that may or
may not already exist on-wiki. Forcing a contributor to create every one
of those items separately, in the right order, by hand, defeats the
point of a schema-driven tool. Three features exist specifically to
remove that bookkeeping — each documented in full in
[`docs/schema-format.md`](./docs/schema-format.md) and
[`docs/resolver.md`](./docs/resolver.md):

### Inline item creation

Any `wikibase-item`-typed property can declare `allowInlineCreation` +
`inlineSchema`. A submitted value for that property can then be either a
reference to an **existing** item (a QID, or `{ label: "..." }` to
search for one) or an **inline object** describing a brand-new item to
create first — itself validated against its own schema, recursively:

```jsonc
"P18": [{ "create": { "schema": "organization", "labels": { "en": "Fundy Research Co." } } }]
```

*Where*: `src/datatypes/wikibaseItem.ts` recognizes the `{ create }`
shape and produces a "pending creation" marker; the resolver creates it
before the item referencing it (see "Recursive resolution" below). In
the web form, a field like this renders an "Existing item" / "Create
new" toggle (`src/routes/web/renderFields.ts`); selecting "Create new"
reveals a nested sub-form built from the inline schema's own properties,
capped at **one level of nesting** — a schema can point at itself (a
song's "part of" can point at another song), and recursing further would
nest forever. See [`docs/web-form.md`](./docs/web-form.md) "Inline item
creation."

### Generic `$id`/`$ref` value reuse

The same inline-created object (or indeed *any* value, of *any*
datatype) is often needed in more than one place in a single submission
— e.g. one newly-created album referenced by several of its songs'
"part of" property. Tagging a value with `$id` and pointing at it
elsewhere with `$ref` avoids describing (or re-creating) it twice:

```jsonc
"P18": { "create": { "$id": "org1", "schema": "organization", "labels": {"en": "Bedford Institute of Oceanography"} } },
"P19": { "$ref": "org1" }
```

*Why generic rather than `wikibase-item`-only*: the mechanism is
recognized by the resolver's own value-processing loop, *before* a
value ever reaches its datatype parser — so no parser needs to know
`$ref` exists, and tagging/reuse works identically for a plain string, a
pending `{ label }` search, or an inline-created item. See
[`docs/resolver.md`](./docs/resolver.md) "Generic `$id`/`$ref`" for the
`idIndex` registry that makes this work, and why a `$ref` targeting the
*same* node it's declared on needs no dependency edge at all.

### Implied statements

Many relationships are naturally reciprocal — if a song is "part of" an
album, the album should get a "has part" statement pointing back at the
song. Writing that second statement by hand on every import is exactly
the kind of thing a tool should do automatically. A schema declares this
once, at its root:

```jsonc
// schemas/song.json — excerpt
"impliedStatements": [
  { "pid": "P46", "subjectRef": "P33", "valueRef": "$self" }
  //  "has part"    "part of" target     this song
]
```

*How*: after the **entire** creation tree succeeds (never during a
partial failure, never during dry-run), the resolver makes a second pass
(`src/resolver/impliedStatements.ts`) that, for every node created under
a schema declaring `impliedStatements`, resolves `subjectRef`/`valueRef`
to concrete QIDs and adds the extra statement via a second
`wbeditentity` call. Critically, *either* endpoint can be a
**pre-existing** item (referenced by bare QID) just as easily as a
same-submission one — linking a song to an album that already exists on
the wiki still tags that album with "has part" back, which is the whole
point: the subject is the thing actually mutated, so this must work
regardless of whether it was created in this request or not. A
qualifier on the implied statement can even be copied verbatim from a
qualifier on the original statement (e.g. carrying a "series ordinal"
qualifier from "part of" over onto the reciprocal "has part"). See
[`docs/schema-format.md`](./docs/schema-format.md) "Implied statements"
and [`docs/resolver.md`](./docs/resolver.md) for the full mechanics,
including why a required property that's only ever filled in by an
ancestor's `impliedStatements` entry has its `cardinality.min` waived
(otherwise it could never be satisfied at creation time, since this
pass runs strictly after).

### Qualifiers

Not every detail belongs on the item as a whole — "instrument" describes
one specific "performer" value, not the song itself. A property can
declare `qualifiers`: other properties attachable to *individual values*
of that statement, submitted as a `{ value, qualifiers }` wrapper rather
than a bare value:

```jsonc
"P26": [{ "value": "Q100", "qualifiers": { "P45": ["Q200", "Q201"] } }]
```

Qualifier values are parsed by the exact same datatype-parser registry a
top-level value would use, but are **deliberately resolved value-only** —
a qualifier can never be inline-created or `$ref`'d, which keeps
qualifier values out of the resolver's dependency graph entirely (see
[§13 Future extensions](./DESIGN.md#13-future-extensions) for why this
is a deliberate scope cut, not an oversight). In the web form, a
qualified property renders a nested qualifier sub-form regardless of
whether the property itself is repeatable — see
[`docs/web-form.md`](./docs/web-form.md) "Qualifiers" for the field-naming
convention this requires.

### Recursive resolution, concretely

Putting the above together, the resolver:

1. Validates a submission top-down against its schema, recursing into
   `{ create }` objects against *their* schema, producing a tree (not
   yet created).
2. Flattens that tree into a dependency graph (shared `$ref` targets
   collapse to one node; a `{ create }` node depends on its own nested
   `{ create }` children) and rejects cycles.
3. Creates leaves first, substituting each new QID wherever it was
   referenced — including multiple places via `$ref` — until only the
   root remains, then creates the root.
4. Runs the implied-statements second pass described above.

Partial failures are never rolled back (Wikibase has no cross-entity
transaction), but the response always reports everything already
created, so a retry can reference those by QID instead of re-creating
them. A `dryRun`/preview mode runs steps 1–3 with zero API calls, so
both the form and API clients can show "this will create 2 new items
and link them like so" before committing to real writes. Full detail:
[`docs/resolver.md`](./docs/resolver.md).

## Properties live once, not once per schema

A property's Wikibase `datatype` and bilingual `labels` are facts about
the property itself, not about any one schema that happens to use it —
so they're declared once, in a `properties.json` sibling to a schema
directory's `*.json` files, and merged onto every property entry at
load time (`loadSchemas()`). This avoids drift between two schemas that
share a property (e.g. both "song" and "album" using "performer").
`properties.json`'s claimed datatype is still just a local, possibly
stale cache — the resolver double-checks it against the wiki's *live*
property metadata at resolve time and rejects the request if they
disagree, since a property can be retyped on-wiki after the schema was
written. Full format and worked examples:
[`docs/schema-format.md`](./docs/schema-format.md).

A schema's own display name/description (`label`/`description`) use this
same bilingual `{ en, "fr-ca"? }` shape, distinct from `labelLanguages`
(which controls which languages the *item being created* gets a
label/description in). `fr-ca` (Canadian French), not plain `fr`, is the
only French variant used anywhere in this project, since
atlanticcommons.ca serves Atlantic Canada's Francophone communities, not
metropolitan France.

## Authentication: MediaWiki OAuth, not a shared account

Edits must be attributable to the real contributing user — not a shared
bot — so any account on atlanticcommons.ca can use this tool via a
standard OAuth 2.0 (falling back to legacy OAuth 1.0a) consumer flow
against the wiki's own `Extension:OAuth`. Access tokens never reach the
browser; they're held server-side keyed by session, and every Wikibase
write for that session is made with the real user's token, so the
wiki's own permissions/blocks are authoritative — this tool doesn't
reimplement authorization. A second, explicitly-configured `bot` mode
(`WIKIBASE_AUTH_MODE=bot`, via `Special:BotPasswords`) exists for
non-interactive/bulk callers with no browser available to complete an
OAuth grant; both modes sit behind the same `WikibaseAuthenticator`
interface. Full flow and the auth-mode table: [`docs/auth.md`](./docs/auth.md).

## The web form is generated, not hand-built

`GET /items/new/:schemaId` renders a complete create-item form straight
from a schema's JSON — there is no separate form definition to maintain
in parallel. Each property's form control comes from its datatype
parser's `formInputType` hint; `cardinality` drives single-input vs.
repeating "+ Add another value" groups; a property with
`allowInlineCreation` gets the existing/create-new toggle described
above; a qualified property gets its nested qualifier sub-form. The form
progressively enhances with small hand-written browser scripts
(`public/js/*.js` — clone a repeat-group `<template>`, toggle the
inline-create sections, serialize the form to the API's JSON shape) but
degrades to a working plain `<form>` POST with JavaScript disabled. A
client-side English/Canadian-French language switcher stores its
preference in `localStorage`. Full routes, rendering rules, and the
bracket-notation field-naming convention: [`docs/web-form.md`](./docs/web-form.md).

## Project layout

```
src/
├── app.ts, server.ts, config.ts   Express wiring, entrypoint, env/config
├── auth/                          OAuth client, session store, requireAuth/attachUser
├── schema/                        loadSchemas(), schema types, schemas/*.json + properties.json
├── i18n/                          bilingual chrome strings (t()/ALL_STRINGS)
├── datatypes/                     one parser per Wikibase datatype + the registry
├── resolver/                      itemResolver.ts, dependencyGraph.ts, impliedStatements.ts
├── wikibase/                      WikibaseApiClient, WikibaseAuthenticator + factory
├── routes/
│   ├── api/                       schemas, items (create/preview), search
│   └── web/                       formRoutes.ts, renderFields.ts, formPayload.ts
└── views/                         eta templates (index, form, result, error)
public/
├── css/form.css
└── js/                            repeatable-field.js, inline-create-toggle.js,
                                    form-submit.js, lang-switch.js
docs/                              authoritative per-module detail (linked throughout this README)
test/                              integration tests (unit tests are colocated under src/ as *.test.ts)
```

Stack rationale and the full tree: [`docs/project-layout.md`](./docs/project-layout.md).

## Getting started

```bash
npm install
cp .env.example .env   # fill in OAuth credentials or bot-password creds, and the wiki's own PIDs
npm run dev             # tsx watch src/server.ts, http://localhost:3000
```

Other scripts:

| Command | What it does |
|---|---|
| `npm run dev` | Run the server with hot reload (`tsx watch`). |
| `npm run build` | Type-check, then copy schema JSON + `.eta` views into `dist/`. |
| `npm start` | Run the built server (`dist/server.js`). |
| `npm test` | Run the full test suite once (`vitest run`). |
| `npm run test:watch` | Run tests in watch mode. |

### Configuration (`.env`)

See [`.env.example`](./.env.example) for the full list. The ones worth
calling out:

- `WIKIBASE_AUTH_MODE` — `oauth` (default, per-user attributable edits)
  or `bot` (single shared service identity for non-interactive/bulk
  use) — see "Authentication" above and [`docs/auth.md`](./docs/auth.md).
- `WIKIBASE_INSTANCE_OF_PID`, `WIKIBASE_FORMATTER_URL_PID`,
  `WIKIBASE_FORMAT_REGEX_PID` — every Wikibase install assigns its *own*
  PIDs to these concepts, so they're read from config rather than
  assumed from another wiki's numbering (e.g. Wikidata's).

## What this does *not* do (v1)

Create-only — no editing or deleting existing items; no statement
references or non-`normal` ranks (qualifiers *are* supported, see
above); no Lexeme/Sense/Form entities; no SPA — the form is
server-rendered with progressive enhancement. Full list, plus other
planned extensions (ShEx-schema generation, batch/CSV import, an
"undo this import" helper): [§13 of `DESIGN.md`](./DESIGN.md#13-future-extensions).

## Further reading

[`DESIGN.md`](./DESIGN.md) is the system-level source of truth; each
`docs/` file below is the authoritative detail for one area (linked from
the relevant `DESIGN.md` section too):

| Doc | Covers |
|---|---|
| [`docs/schema-format.md`](./docs/schema-format.md) | Item schema + `properties.json` format, qualifiers, `$id`/`$ref`, implied statements |
| [`docs/datatype-parsers.md`](./docs/datatype-parsers.md) | The `DatatypeParser` interface, registry, per-datatype notes |
| [`docs/resolver.md`](./docs/resolver.md) | The resolver's algorithm, dependency graph, qualifiers, implied statements, dry-run |
| [`docs/auth.md`](./docs/auth.md) | The OAuth flow and OAuth-vs-bot auth mode selection |
| [`docs/api-design.md`](./docs/api-design.md) | Full route table and payload/error shapes |
| [`docs/web-form.md`](./docs/web-form.md) | Web form routes, rendering rules, i18n, testing strategy |
| [`docs/project-layout.md`](./docs/project-layout.md) | Stack rationale and the full directory tree |
| [`docs/wikibase-api-client.md`](./docs/wikibase-api-client.md) | `WikibaseApiClient` implementation notes |

For contribution conventions (when to update `DESIGN.md`, testing
requirements, commit granularity), see [`AGENTS.md`](./AGENTS.md).
