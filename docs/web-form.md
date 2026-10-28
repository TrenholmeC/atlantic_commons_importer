# Web form module

Implements DESIGN.md §9 ("Web form"). Source: `src/routes/web/formRoutes.ts`,
`src/routes/web/formPayload.ts`, `src/views/*.eta`, `public/js/*.js`,
`public/css/form.css`.

## Routes

See DESIGN.md §9 for the authoritative table. Summary:

- `GET /` — schema picker.
- `GET /items/new/:schemaId` — renders the form.
- `POST /items/new/:schemaId` — no-JS fallback; builds the `POST /api/items`
  JSON payload server-side and forwards it (via Node's native `fetch`, same
  origin, forwarding the session cookie) to this app's own `/api/items`.

## Field naming convention

Every property input uses PHP/qs-style bracket array notation so that
Express's `urlencoded({ extended: true })` body parser (backed by `qs`)
always hands back an array for that property, whether one slot was filled
in or several:

```
labels[en]              -> req.body.labels.en            (string)
descriptions[en]         -> req.body.descriptions.en       (string)
properties[P33][]        -> req.body.properties.P33        (string[])
```

The trailing `[]` is used even for `cardinality.max === 1` properties
(which render only one `<input>`), because `qs` always produces an array
for a `[]`-suffixed key regardless of how many times it appears — this
keeps `formPayload.ts`'s normalization logic branch-free between the
single-input and repeating-group cases.

The browser-side `public/js/form-submit.js` script parses this same
bracket notation back out of a `FormData` by hand (it can't import the
server's TypeScript), so the two implementations are intentionally
parallel. If the convention ever changes, update both.

## Payload building (`src/routes/web/formPayload.ts`)

`buildItemPayload(schema, submission)` is a pure function — no Express
types, no I/O — so it's unit-tested directly (`formPayload.test.ts`)
without spinning up an app. It:

- Emits the exact shape documented in DESIGN.md §8: `{ schema, labels,
  descriptions, properties }`, with every `properties[pid]` always an
  array.
- Includes **every** schema property's `pid` as a key, even if nothing was
  submitted for it (empty array) — so `/api/items` always sees a
  consistent key set to validate cardinality against.
- Drops empty/whitespace-only string slots (left over from unfilled
  "add another value" rows, or the no-JS fallback's pre-rendered extra
  slot).
- Passes non-string values through untouched — future-proofing for when a
  `wikibase-item` picker might submit a structured `{id: "Q1"}` or
  `{create: {...}}` object instead of a bare string once that parser
  exists.

It does **not** validate cardinality, datatype shape, or anything else
semantic — that's `/api/items`'s job (a different module).

## Datatype fallback

`resolveFormInputType()` in `formRoutes.ts` looks up
`parserRegistry[datatype]?.formInputType` and falls back to `'text'` when
no parser is registered for that datatype yet. As of this writing that
covers `wikibase-item` and `external-id` (both used by the bundled `song`
schema) — they render as plain text inputs with a hint in the form
explaining that a bare ID (e.g. a QID like `Q100`) is expected, until
their dedicated parsers land.

## CSRF

A token is generated once per session (`req.session.csrfToken`, piggy-
backing on the existing `express-session` cookie) and embedded as a hidden
`_csrf` field by `GET /items/new/:schemaId`. `POST /items/new/:schemaId`
rejects with `403` if the submitted field is missing or doesn't match the
session's copy. The JSON-serializing JS path (`form-submit.js`) posts
straight to `/api/items` instead and relies on that route's own session +
`X-Requested-With` header check (DESIGN.md §11) rather than this token,
since it never goes through `/items/new/:schemaId` at all.

## Testing strategy

- `src/routes/web/formPayload.test.ts` — unit tests for the pure
  payload-building function (valid input, single-vs-multi normalization,
  empty-slot dropping, missing properties, non-string passthrough).
- `test/webForm.test.ts` — supertest integration tests for `GET /`,
  `GET /items/new/:schemaId` (including asserting the right branch —
  single input vs. repeating group — renders per property), the 404 case,
  the CSRF-rejection case, and a full no-JS `POST` round trip. Since
  `POST /api/items` doesn't exist in this worktree (a different, isolated
  module is building it concurrently), these tests mount a tiny fake
  `/api/items` handler **in the test file only** to capture what the form
  POSTs and assert on its shape, plus one test with no `/api/items`
  handler at all to confirm a 404 from upstream is relayed as a rendered
  error page rather than crashing the request.
- Manually verified by booting `npm run dev` and `curl`-ing `GET /`,
  `GET /items/new/song` (confirming real single-input markup for
  `P33`/`P26` and a real repeating-group/`<template>`/add-button for
  `P35`), the static JS/CSS assets, and a full no-JS `POST` round trip
  (which correctly relays the current 404 from the not-yet-existing
  `/api/items`).
