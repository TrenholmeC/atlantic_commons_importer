# Web form module

The full design for the schema-driven web form, plus implementation notes.
DESIGN.md §9 has just a brief pointer here. Source:
`src/routes/web/formRoutes.ts`, `src/routes/web/formPayload.ts`,
`src/views/*.eta`, `public/js/*.js`, `public/css/form.css`,
`src/i18n/translations.ts`.

The form is **server-rendered** (templating via `eta`) directly from the
same schema JSON consumed by the API — there is no separate form
definition to keep in sync.

## Routes

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` | Lists registered schemas (id, label, description) with a link to each one's form. |
| `GET` | `/items/new/:schemaId` | Renders the create-item form for one schema. `404`s for an unknown schema id. |
| `POST` | `/items/new/:schemaId` | No-JS fallback (see below): builds the `POST /api/items` payload server-side from the form-encoded body and forwards it, via this same app's own base URL, to `POST /api/items`, then renders the result (or relays a validation-error response) as HTML. |

`createFormRouter(registry: SchemaRegistry): Router` is mounted at `/` in
`src/app.ts`, alongside `express.static` serving `public/`.

## Rendering rules

- For each schema property, the renderer picks a form control from the
  registered datatype parser's `formInputType` (text / select+autocomplete /
  date / number / lat-lon pair / file-upload-or-URL / nested item-picker).
  See "Datatype fallback" below for what happens when no parser is
  registered yet for a property's datatype.
- **Multi-value support, driven by `cardinality`**: every property's
  value is always submitted/posted as an array (matching the API's
  payload shape — `docs/api-design.md`), but the *input widget* depends
  on `cardinality.max`:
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
- **Item-reference fields** (`wikibase-item`) render as an autocomplete
  box (hitting `/api/search-items`) with a toggle to switch to "create
  new" mode once that UI lands; today — since that UI piece isn't wired
  yet — they render as the plain-text fallback below (e.g. type a bare
  QID like `Q100`).
- A **preview step** (calling `/api/items/preview`) is planned but not yet
  wired into the form; see DESIGN.md §12/§13. Today the form goes
  straight to create.
- **Qualifiers** (`docs/schema-format.md`) have no form UI yet at all —
  the form can only submit a bare value per property, never the
  `{ value, qualifiers }` wrapper; see DESIGN.md §13.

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

- Emits the exact shape documented in `docs/api-design.md`: `{ schema,
  labels, descriptions, properties }`, with every `properties[pid]`
  always an array.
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
no parser is registered for that datatype yet. The renderer never errors
on a missing parser — the form stays usable while remaining datatype
modules (`docs/datatype-parsers.md`) land independently, with a hint in
the form explaining that a bare ID (e.g. a QID like `Q100`) is expected
for anything still on the text fallback.

## UI language switcher (English / Canadian French)

Distinct from a schema's `labelLanguages` (which languages the *item being
created* gets a label/description in) and from a property's bilingual
`labels` in `properties.json` (`docs/schema-format.md`) — this is which
language the form's own fixed chrome (headings, button text, legends,
error/result messages) renders in. The chosen language is **client-side
state, stored in the browser's `localStorage`**
(`atlanticCommonsUiLang`), not a URL param or server session — so
switching never navigates/reloads, and the preference isn't tied to one
link.

- **Server-rendered initial guess**: every form route still renders once
  in a language picked server-side, via `resolveAcceptLanguage()` reading
  the request's `Accept-Language` header (defaulting to English if
  absent/unparseable; any French tag maps to `fr-ca`, the only French
  variant this project supports). This is what a client with JS
  disabled, or a first-ever visit before anything is in `localStorage`,
  actually sees — there is no other way to localize the page for those
  cases, since the server cannot read `localStorage`.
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
- Schema-level `label`/`description` (e.g. "Song") are not bilingual yet
  and are unaffected by this switch — see DESIGN.md §13.

## Submission

On submit, a second progressive-enhancement script
(`public/js/form-submit.js`) intercepts the form, serializes it into the
same JSON shape `POST /api/items` expects (`docs/api-design.md` —
bracket-notation field names like `properties[P33][]` and `labels[en]`
are parsed back into a nested object, arrays are trimmed of empty slots),
and calls `POST /api/items` directly via `fetch`. **Without JS**, the
form instead does a plain POST to this module's own
`POST /items/new/:schemaId`, which builds the identical JSON object
server-side and forwards it (via Node's native `fetch`) to this same
app's `POST /api/items` — it does not reimplement that route's logic.

## CSRF

A token is generated once per session (`req.session.csrfToken`,
piggy-backing on the existing `express-session` cookie — sessions are
already cookie-backed per DESIGN.md §7/§11) and embedded as a hidden
`_csrf` field by `GET /items/new/:schemaId`. `POST /items/new/:schemaId`
rejects with `403` if the submitted field is missing or doesn't match the
session's copy, before anything is forwarded to `/api/items`. This is the
practical form of "double-submit cookie" available here: rather than a
second, independent cookie, the existing session cookie *is* the
server-held half of the pair, and the form field is the submitted half.

The JSON-serializing JS path (`form-submit.js`) posts straight to
`/api/items` instead and relies on that route's own session +
`X-Requested-With` header check (DESIGN.md §11) rather than this token,
since it never goes through `/items/new/:schemaId` at all.

## Testing strategy

- `src/routes/web/formPayload.test.ts` — unit tests for the pure
  payload-building function (valid input, single-vs-multi normalization,
  empty-slot dropping, missing properties, non-string passthrough).
- `test/webForm.test.ts` — supertest integration tests for `GET /`,
  `GET /items/new/:schemaId` (including asserting the right branch —
  single input vs. repeating group — renders per property), the 404 case,
  the CSRF-rejection case, the language-switch behavior (Accept-Language
  header, `window.__I18N__`/`data-lang` markup), and a full no-JS `POST`
  round trip.
- Manually verified by booting `npm run dev` and `curl`-ing the live
  routes, the static JS/CSS assets, and full no-JS `POST` round trips.
