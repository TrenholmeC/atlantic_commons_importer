# API design

The full route table and payload/error shapes for the JSON API. DESIGN.md
§8 has just a brief pointer here — this file is the authoritative detail.

All endpoints require an authenticated session (`401` otherwise) except
schema listing, which is read-only metadata.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/schemas` | List available item schemas (id, label, description). |
| `GET` | `/api/schemas/:id` | Full schema document. |
| `GET` | `/api/schemas/:id/form` | Form-rendering config derived from the schema (input types, options, i18n labels) — lets non-HTML clients build their own UI. |
| `GET` | `/api/search-items?q=&instanceOf=` | Proxy to `wbsearchentities`, for autocomplete on `wikibase-item` fields; `instanceOf` applies the schema's `allowedValues` hint. |
| `POST` | `/api/items/preview` | Dry-run validate + resolve a payload; no writes. Returns resolved claim tree + any validation errors, keyed by JSON-pointer-ish path for field-level display. |
| `POST` | `/api/items` | Validate, resolve, and create. Returns `{ created: [{ qid, labels }, ...], root: qid, impliedStatementErrors? }` — the last field is present only if a schema-declared `impliedStatements` write (`docs/resolver.md`) failed non-fatally after creation already succeeded. |
| `GET` | `/auth/login`, `/auth/callback`, `POST /auth/logout` | OAuth flow (DESIGN.md §7 / `docs/auth.md`). |
| `GET` | `/api/me` | Current authenticated username, for the form's "logged in as" display. |

## Request payload shape (`POST /api/items`)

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
(see `docs/schema-format.md` / `docs/resolver.md`) — e.g.
`"P26": [{ "value": "Q100", "qualifiers": { "P45": ["Q200"] } }]`.

## Validation error response shape

```jsonc
{
  "error": "validation_failed",
  "fields": [
    { "path": "properties.P22[0]", "message": "\"May 1990\" is not a recognized date." },
    { "path": "properties.P40[0]", "message": "Could not extract an ORCID iD from that URL." }
  ]
}
```
