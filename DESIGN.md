# Atlantic Commons Wikibase Item Importer — Design Document

Each section below is a brief summary; the authoritative detail for the
larger topics lives in `docs/`:

| Doc | Covers |
|---|---|
| `docs/schema-format.md` | Item schema + `properties.json` format, qualifiers (§4) |
| `docs/datatype-parsers.md` | The `DatatypeParser` interface, registry, per-datatype notes (§5) |
| `docs/resolver.md` | The resolver's algorithm and internal data structures (§6) |
| `docs/auth.md` | The OAuth flow and OAuth-vs-bot auth mode selection (§7) |
| `docs/api-design.md` | Full route table and payload/error shapes (§8) |
| `docs/web-form.md` | Web form routes, rendering rules, i18n, testing (§9) |
| `docs/project-layout.md` | Stack rationale and the full directory tree (§10) |
| `docs/wikibase-api-client.md` | `WikibaseApiClient` implementation notes |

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

An item schema is a JSON document (`src/schema/schemas/*.json`) describing
one "shape" of item — which properties it carries, their cardinality, and
optional constraints. A property's `datatype` and `labels` are *not*
repeated per schema; they live once in a sibling `properties.json` per
schema directory, and `loadSchemas()` enriches each property entry with
them at load time. A schema's top-level `instanceOf` auto-adds the
"instance of" statement(s). Properties can also declare **qualifiers** —
other properties attachable to individual values of a statement (e.g.
"instrument" on one "performer" value) — submitted as a
`{ value, qualifiers }` wrapper instead of a bare value. Any top-level
value, of any datatype, can also carry a local `$id` (composable with the
qualifiers wrapper) for reuse elsewhere in the same payload via `$ref` —
see §6.

See `docs/schema-format.md` for the full format, worked examples, and the
qualifier/`$id`/`$ref` wrapper shapes.

---

## 5. Datatype parser framework

Every Wikibase datatype has a dedicated parser (`src/datatypes/*`) behind
a common `DatatypeParser` interface — `parse()`/`format()` plus a
form-input-type hint — registered by datatype string in
`src/datatypes/registry.ts`. This is the extensibility seam: adding a new
datatype means adding one file. `external-id` (accepting both bare IDs
and URLs, by resolving the property's live formatter URL) and
`wikibase-item` (existing reference, `{label}` search, or inline
creation) carry the most special-casing.

See `docs/datatype-parsers.md` for the interface, the full registry, and
per-datatype notes.

---

## 6. Recursive item resolution & creation

The resolver (`src/resolver/itemResolver.ts`) is the orchestrator that
turns a validated submission tree into actual Wikibase edits: it
validates every property's value against its datatype parser, flattens
any inline `{create}` objects into a dependency graph (rejecting cycles,
deduplicating shared `$ref`s), and creates leaves-first so each inline
sub-item's QID exists before the item referencing it is created. `$id`/
`$ref` tagging is generic — recognized by the resolver itself before a
value reaches its datatype parser, so any value of any datatype (not just
an inline-created item) can be tagged and later substituted elsewhere.
Qualifiers attach to individual values and are resolved value-only —
never inline-created or `$ref`'d — so they never enter the dependency
graph. Once the whole tree has been created successfully, a second pass
adds any schema-declared `impliedStatements` — reciprocal statements
between two items *both created in the same submission* (e.g. a song
"part of" an inline-created album gets a "has part" statement added back
on that album) — reported non-fatally if a write fails, since the main
creation has already succeeded by then; never run on a partial failure or
during dry-run. A dry-run/preview mode runs the same validation with zero
API calls; partial failures are reported (not thrown) alongside
everything already created.

See `docs/resolver.md` for the full algorithm, the internal node/claim
representation, and qualifier handling.

---

## 7. Authentication: MediaWiki OAuth

Any account on atlanticcommons.ca can use the service via a standard
OAuth 2.0 (or legacy 1.0a) consumer flow against the wiki's
`Extension:OAuth` — edits are attributed to the real logged-in user, not
a shared identity, by default. A second, explicitly-configured `bot`
auth mode (`WIKIBASE_AUTH_MODE=bot`, via `Special:BotPasswords`) exists
for non-interactive/service callers with no browser available to
complete an OAuth grant; both modes sit behind the same
`WikibaseAuthenticator` interface so the rest of the app doesn't need to
know which is active.

See `docs/auth.md` for the full OAuth flow, the auth-mode table, and
implementation notes.

---

## 8. API design

`GET /api/schemas[/:id]` lists/returns schemas (no auth required);
`POST /api/items/preview` dry-runs a submission with zero writes;
`POST /api/items` validates, resolves, and creates for real; `/auth/*`
(§7) and `GET /api/me` round out session management. Every endpoint
except schema listing requires an authenticated session. The request
payload mirrors a schema's `properties` (every value an array; a value
can be a `{ value, qualifiers }` wrapper — §4/§6); validation failures
come back as a list of `{ path, message }` field errors.

See `docs/api-design.md` for the full route table and payload/error
shapes.

---

## 9. Web form

The form is **server-rendered** (`eta`) directly from the same schema
JSON the API consumes — there is no separate form definition to keep in
sync. `GET /` lists schemas; `GET /items/new/:schemaId` renders one;
`POST /items/new/:schemaId` is the no-JS fallback that builds the same
JSON payload server-side and forwards it to `POST /api/items`. Form
controls follow each property's datatype parser (falling back to plain
text if none is registered yet); multi-value fields are driven by
`cardinality` (single input vs. a repeating `<template>` group);
submission is progressively enhanced via `fetch`; CSRF uses the existing
session cookie as the double-submit pair's server half. A non-repeatable
property that declares qualifiers (§4) renders a nested qualifier
sub-form and submits the `{ value, qualifiers }` wrapper — see §13 for
the one combination that still falls back to a bare value (a repeatable
*and* qualified property). A client-side English/Canadian French
language switcher stores its preference in the browser's `localStorage`,
falling back to the browser's own language — see §13 for what else it
doesn't cover yet (schema-level names).

See `docs/web-form.md` for routes, rendering rules, the field-naming
convention, the i18n mechanism, and testing strategy.

---

## 10. Tech stack & project layout

Node.js + TypeScript (strict) + Express, `eta` for server-rendered views,
hand-authored plain JS for the handful of browser-side
progressive-enhancement scripts (no bundler), `zod` for schema/request
validation, native `fetch` for all Wikibase calls, and `vitest` +
`supertest` for testing.

See `docs/project-layout.md` for the full stack rationale and directory
tree.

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
- Qualifier support in the web form for a property that is **both**
  repeatable and qualified — today the form only renders the
  `{ value, qualifiers }` sub-form for a property capped at one value
  (§9); a repeatable-and-qualified property still renders, just without
  qualifier inputs, as if it declared none.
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
