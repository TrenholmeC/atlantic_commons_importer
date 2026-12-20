# Web form module

The full design for the schema-driven web form, plus implementation notes.
DESIGN.md §9 has just a brief pointer here. Source:
`src/routes/web/formRoutes.ts`, `src/routes/web/renderFields.ts`,
`src/routes/web/formPayload.ts`, `src/views/*.eta`, `public/js/*.js`,
`public/css/form.css`, `src/i18n/translations.ts`.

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
- **Item-reference fields** (`wikibase-item`) render as a plain text
  input (e.g. type a bare QID like `Q100`) — a real autocomplete box
  hitting `/api/search-items` hasn't landed yet. A field that also
  declares `allowInlineCreation` additionally gets an "Existing item" /
  "Create new" toggle next to that input — see "Inline item creation"
  below.
- A **preview step** (calling `/api/items/preview`) is planned but not yet
  wired into the form; see DESIGN.md §12/§13. Today the form goes
  straight to create.
- **Qualifiers** (`docs/schema-format.md`) get a nested sub-form,
  regardless of whether the property itself is capped at one value or
  repeatable; see "Qualifiers" below for the field-naming convention.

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

## Qualifiers

A property that declares `qualifiers` (`docs/schema-format.md`) renders a
nested qualifier sub-form inside its fieldset, and switches its own field
naming from the plain `properties[PID][]` above to an indexed,
wrapper-shaped form — **regardless of whether the property itself is
repeatable** (this restriction was lifted — see "Repeatable *and*
qualified properties" below):

```
properties[P32][0][value]                 -> req.body.properties.P32[0].value              (string)
properties[P32][0][qualifiers][P34][]     -> req.body.properties.P32[0].qualifiers.P34      (string[])
```

For a non-repeatable property the `[0]` is a fixed index that never
changes. Each qualifier's *own* values still use the plain flat `[]`
notation nested under that index, so a qualifier that is itself
repeatable (e.g. `P34` "series ordinal") reuses the exact same
`public/js/repeatable-field.js` clone-a-`<template>` mechanism as any
other repeatable field. Each qualifier's own
repeat-group/template/add-button is namespaced as
`<mainPid>-<rowIdx>-q-<qualifierPid>` (e.g. `P32-0-q-P34`) rather than
just `<qualifierPid>`, so it can't collide with some other property (or
another row of the same repeatable property) that happens to share the
same qualifier pid.

### Repeatable *and* qualified properties (`renderFields.ts`)

A property that's both repeatable and qualified — e.g. an album's "has
part" (`P32`), repeatable, qualified by a track's "series ordinal"
(`P34`) — needs each value's own index to actually vary (`[0]`, `[1]`,
...) as more values are added via "+ Add another value", not stay fixed
at `0`. `public/js/repeatable-field.js` handles this: the `<template>`
block's `name`/`data-pid` attributes carry the literal placeholder
`__IDX__` wherever an index belongs, and the clone step substitutes the
group's next free index (tracked via `data-next-index` on the
`.repeat-group`, set initially by the server to the number of
pre-rendered rows). A `.repeat-group` that doesn't use the placeholder —
every repeat-group that existed before this feature — clones verbatim,
exactly as before; removing a row can leave index gaps (`0, 2` after
removing row `1`), which `qs` compacts into a dense array automatically,
so this needs no special handling either.

### Cleaning a qualified value (`normalizePropertyValues`)

`formPayload.ts`'s `buildItemPayload()` (and `form-submit.js`'s JS
mirror) recognize the wrapper the same way the resolver does — a plain
object with a `qualifiers` key (or a `create` key alongside a sibling
`value` key — see "Inline item creation" below) — wherever it shows up in
a property's value array, regardless of whether the schema happens to
declare qualifiers for that PID:

- The wrapped `value` is trimmed the same way a bare value would be; if
  it ends up blank (and there's no usable `create` sub-form — see below),
  the **whole entry** is dropped (same as a blank bare value today).
- Each qualifier's own array of raw values is cleaned with the exact same
  `normalizeValues()` used for ordinary properties (trim, drop blanks);
  a qualifier pid left with zero values after cleaning is omitted from
  the qualifiers object entirely, rather than submitted as an empty
  array.
- If every qualifier ends up omitted this way, the entry collapses back
  down to a bare value (`"Q100"`, not `{ value: "Q100", qualifiers: {}
  }`) — a qualified field with nothing filled in for its qualifiers
  degrades to exactly what submitting it as an unqualified field would
  have produced.

## Inline item creation

A property that declares `allowInlineCreation`/`inlineSchema`
(`docs/schema-format.md`) — e.g. an album's "has part" (`P32`), which can
create a brand new `song` rather than only linking to an existing one —
gets an "Existing item" / "Create new" radio toggle next to its value
input (`src/routes/web/renderFields.ts`). Selecting "Create new" reveals
a nested sub-form built from the *inline schema's own properties*: its
own labels/descriptions fields, plus one row per property, named under
the owning row's `create` key:

```
properties[P32][0][value]                              -> existing-item QID/label text, if that mode is used
properties[P32][0][create][labels][en]                 -> the new song's own English label
properties[P32][0][create][descriptions][en]           -> the new song's own English description
properties[P32][0][create][properties][P26][]          -> the new song's own "performer"
```

**Capped at one level of nesting.** `song`'s own `P33` ("part of") also
declares `allowInlineCreation: true, inlineSchema: "song"` — a schema can
point at itself. Rendering that recursively would nest forever (create a
song → create a song → ...), so `toRenderedField()` takes an `allowInline`
flag: `true` for a schema's own top-level properties, `false` when
building a nested sub-form's fields. A nested field's own
`allowInlineCreation` is simply ignored — it renders as a plain
existing-item input, with no toggle of its own — though it still renders
its own qualifier sub-form if it declares one (qualifiers carry no
further recursion risk).

**Fields the owner schema already sets automatically are omitted.** If
the outer schema declares an `impliedStatements` entry whose `subjectRef`
is this property's own pid (`docs/schema-format.md`) — i.e. one that
resolves its subject to *this* inline-created item — that entry's own
`pid` is dropped from the nested sub-form entirely
(`impliedPidsForInlineCreate()` in `renderFields.ts`). The bundled
`album` schema's "has part" (`P32`) declares two such entries: one
implies "part of" (`P33`) back onto every song it creates, the other
copies the album's own "performer" (`P26`) onto it too (`subjectRef:
"P32", valueRef: "P26"` — the subject is the song, the value is
whatever the album's *own* `P26` points to). The nested song sub-form
therefore never offers either field — filling one in would be redundant
at best (it's set automatically once the tree is created) and misleading
at worst (a value typed there would be silently overwritten).

This check is scoped to `subjectRef === <this property's pid>`
specifically, not just "any implied statement with a matching pid" — an
entry whose `pid` happens to equal a nested field's pid, but whose
`subjectRef` resolves somewhere else entirely (e.g. back onto the
performer item itself, rather than onto the song being created), must
not exclude that field; `renderFields.test.ts` exercises this
specifically with a synthetic schema, since getting it wrong either way
is easy to miss by eye.

**No `hidden` attribute server-side.** Without JS, both the existing-item
input and the create-new sub-form stay fully visible and usable — the
"whichever one you actually fill in wins" rule below is what makes that
safe. With JS, `public/js/inline-create-toggle.js` hides whichever
section the checked radio doesn't match (both at page load, and on every
`change` event, via delegation — so it also applies to toggles cloned
later by `repeatable-field.js`).

**Which one wins, server-side.** `formPayload.ts`'s
`normalizeInlineCreate()` (and `form-submit.js`'s mirror) only treats the
`create` sub-form as real if it ends up with a non-blank label — an item
can't be created without one. When it does, the row's final value becomes
`{ create: { labels, descriptions?, properties? } }` (exactly the shape
the resolver's `wikibaseItem` parser already recognizes, DESIGN.md §6),
*taking priority* over the row's plain `value` even if that's also
non-blank (typing a label is a clearer signal of intent than a leftover
value from switching modes). If the sub-form has no label, the row falls
back to its plain `value` exactly as if `allowInlineCreation` weren't
declared. A nested property's own values are normalized with the same
`normalizePropertyValues()` a top-level property's are — so a nested
property that itself carries qualifiers (like the self-referential
`song.P33` case) still gets its `{ value, qualifiers }` wrapper correctly
unwrapped/collapsed, not just flattened.

`form-submit.js` additionally needs an `arrayifyNumericKeys()` pass that
`formPayload.ts` doesn't: `qs` (server-side) already treats a purely-
numeric bracket segment like `[0]` as an array index, but the browser
script's own hand-rolled `setNested()` builds a plain object keyed `"0"`
for every segment regardless — so a post-processing pass walks the whole
parsed object afterward and promotes any `{"0": ..., "1": ...}` run of
consecutive numeric keys into a real array, to match `qs`'s behavior
exactly before the rest of the payload-building logic (shared with the
server path, conceptually) runs.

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
- Recognizes and cleans the `{ value, qualifiers }` wrapper for a
  qualified value, and the `{ value, create }` wrapper for an
  inline-creatable one — see "Qualifiers" and "Inline item creation"
  above.

It does **not** validate cardinality, datatype shape, or anything else
semantic — that's `/api/items`'s job (a different module).

## Datatype fallback

`computeValueMeta()` in `src/routes/web/renderFields.ts` looks up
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
- Schema-level `label`/`description` (e.g. "Song"/"Chanson") are bilingual
  the same way a property's own `labels` are (`docs/schema-format.md`),
  and follow this same switch: the schema list (`GET /`) and the
  create-item form's hint paragraph embed them via `data-label-en`/
  `data-label-fr-ca` attributes exactly like a property's legend does;
  the page `<title>`/`<h1>` and an inline-create sub-form's legend
  interpolate a schema's `label` into a chrome string (`{schema}` in
  `createItemTitle`/`createItemHeading`/`newItemLegend`), so their
  `data-i18n-vars` carries the *whole* bilingual `{en, "fr-ca"}` object
  rather than one already-resolved string — `interpolate()` in
  `public/js/lang-switch.js` picks the right half of an object-valued var
  itself, keyed by whichever language is being applied, falling back to
  `en`.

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

- `src/routes/web/renderFields.test.ts` — unit tests for the pure
  view-model builder and HTML renderer: `inlineForm` only populated when
  `allowInline` is true, never recursing a second level, qualifier UI
  rendering regardless of repeatability, the indexed wrapper/placeholder
  markup for a repeatable-and-qualified(-and-inline-creatable) field, and
  a regression test for correctly nesting a qualifier *inside* an
  inline-create sub-form rather than mangling the bracket path.
- `src/routes/web/formPayload.test.ts` — unit tests for the pure
  payload-building function (valid input, single-vs-multi normalization,
  empty-slot dropping, missing properties, non-string passthrough, the
  qualified-value wrapper: trimming, blank-qualifier omission, collapsing
  to a bare value, dropping a blank-valued entry even with qualifiers
  filled in; and inline item creation: building `{ create: {...} }` when
  the sub-form has a label, taking priority over a blank *or* non-blank
  existing-item value, falling back to the plain value when the sub-form
  has no label, dropping blank descriptions/properties, carrying a
  qualifier alongside an inline-created value, and recursively unwrapping
  a qualified nested property inside the sub-form).
- `test/webForm.test.ts` — supertest integration tests for `GET /`,
  `GET /items/new/:schemaId` (including asserting the right branch —
  single input vs. repeating group — renders per property, the nested
  qualifier fieldset/field-naming for a qualified property, and — for the
  bundled `album` schema's "has part" — the existing/create-new toggle,
  the nested one-level-deep `song` sub-form, and the repeatable wrapped
  row's `data-next-index`/`__IDX__` template markup), the 404 case, the
  CSRF-rejection case, the language-switch behavior (Accept-Language
  header, `window.__I18N__`/`data-lang` markup), and full no-JS `POST`
  round trips (including qualifier values, and inline item creation both
  taking effect and falling back to a plain value).
- Manually verified by booting `npm run dev` and exercising the real
  `album`/`song` pair end to end against `POST /api/items/preview` (never
  the real create endpoint, to avoid writing to the live wiki while
  iterating) — the rendered toggle/qualifier/nested-sub-form markup, the
  no-JS `POST` payload it builds (including the nested-qualifier-collapse
  bug the live test caught and `formPayload.ts` fixed — see its
  `normalizeInlineCreate()` doc comment), and the resulting preview
  correctly describing both the reciprocal "part of" implied statement on
  the inline-created song and the reciprocal "has part" implied statement
  on a pre-existing album referenced by bare QID.
