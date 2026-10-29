# Datatype parser framework

The full spec for `src/datatypes/*`. DESIGN.md §5 has just a brief pointer
here — this file is the authoritative detail.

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

## Notable parsers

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

**`external-id`** — see below, the property with the most special-casing.

**`wikibase-item`** — see below, the other property with special-casing
(inline creation).

**`wikibase-property`** — same shape as `wikibase-item` but resolves/
validates against property entities (PIDs) instead of items; inline
creation is not offered (creating new properties is out of scope — it
requires wiki-admin rights atlanticcommons.ca reserves separately).

## External-id: accepting both IDs and URLs

External-id properties (ORCID, VIAF, ISNI, GitHub username, etc.) are the
one place users most often paste a URL instead of a bare ID. The parser:

1. Receives raw input, e.g. `"https://orcid.org/0000-0001-2345-6789"` or
   `"0000-0001-2345-6789"`.
2. Looks up the property's **formatter URL** (the formatter-URL statement
   on the property entity — e.g. `https://orcid.org/$1` for atlanticcommons.ca's
   ORCID iD property — via the Wikibase API, using the formatter-URL PID
   configured for this install; cached per property for the process
   lifetime, TTL-refreshed — see `docs/wikibase-api-client.md`).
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

## `wikibase-item`: existing reference or inline creation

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
(`docs/resolver.md`), because creation must happen in dependency order and
be visible to sibling resolutions (e.g. two properties both referencing
the same inline object by a local `$ref`-style key, or needing to roll
back on partial failure).

The parser's output for an unresolved inline object is a placeholder
(`{ snakType: 'pending-create', createSpec: {...} }`) that the resolver
replaces with a concrete `{ snakType: 'value', dataValue: { type:
'wikibase-entityid', value: { id: 'Q<new>' } } }` once the sub-item is
created.
