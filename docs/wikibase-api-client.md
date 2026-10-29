# Wikibase API client

`src/wikibase/apiClient.ts` wraps `${WIKIBASE_BASE_URL}/w/api.php`. See
DESIGN.md §3/§6 and `docs/datatype-parsers.md` for where it fits; this
doc covers implementation details that don't belong in those.

## Property metadata cache

`getPropertyMetadata(pid)` calls `wbgetentities` and caches the result
in-memory, per `WikibaseApiClient` instance, for `metadataTtlMs` (default
10 minutes). There's no shared/cross-process cache (no Redis, no disk) —
each process builds its own cache as it goes. This is deliberate for v1:
property metadata changes rarely, a 10-minute staleness window is fine,
and a shared cache adds an operational dependency for no real benefit at
this scale.

The cache key is just the PID; there's no per-wiki namespacing because one
process only ever talks to one `WIKIBASE_BASE_URL`.

Note there is no separate `src/wikibase/propertyMetadata.ts` file, despite
an earlier project-layout sketch listing one — the cache turned out small
enough (a `Map` + TTL check) to live directly in `apiClient.ts` next to
the method that uses it, rather than as its own module.
`docs/project-layout.md` reflects this.

## Why `datatype` is on `PropertyMetadata`

`getPropertyMetadata()` also returns the property's real on-wiki
`datatype` (straight off the `wbgetentities` response), not just the
formatter-URL/format-regex values `docs/datatype-parsers.md` describes.
The resolver (`src/resolver/itemResolver.ts`) uses this for the live
datatype double-check described in `docs/schema-format.md` ("the server
double-checks this against live property metadata at resolve time and
rejects mismatches") — that check didn't have anywhere to get its data
from otherwise.

## Authentication is always injected, never ambient

`createItem()` takes a `WikibaseAuthenticator` explicitly (see
`src/wikibase/authenticator.ts` and DESIGN.md §7) rather than reading
config/session state itself. This keeps `WikibaseApiClient` authless and
easy to unit-test with a fake authenticator, and keeps "which identity is
this write happening as" a decision made once, by the caller
(`src/wikibase/authenticatorFactory.ts`), instead of threaded implicitly
through the client.

## CSRF tokens

Every MediaWiki write action needs a CSRF token, fetched via
`action=query&meta=tokens&type=csrf` — this is true regardless of whether
the request is OAuth-bearer-authenticated or cookie-authenticated (bot
password), so `createItem()` fetches one fresh via the authenticator on
every call rather than trying to cache/reuse it. Tokens are cheap to fetch
and reusing a stale one across requests is a common source of
hard-to-debug `badtoken` errors, so this trades one extra round-trip per
write for simplicity.

## `addClaims()` — editing an existing item

`createItem()` is the only write method for v1's main create path (DESIGN.md
§1 non-goals: no editing/deleting existing items *in general*). `addClaims(qid,
claims, auth, summary?)` is a narrow, deliberate exception: a `wbeditentity`
call against `id=<qid>` (no `new` param) that merges the given claims into
an item that already exists — used exclusively by the resolver's
post-creation "implied statements" pass (`docs/resolver.md`,
`src/resolver/impliedStatements.ts`) to add a reciprocal statement on
another item created in the *same submission*. It is never used to edit an
arbitrary pre-existing item reached by bare QID. It reuses the same
CSRF-token fetch `createItem()` does.

## Cookie handling for bot-password auth

Node's native `fetch` (undici) has no automatic cookie jar.
`BotPasswordAuthenticator` (`src/wikibase/authenticator.ts`) keeps a tiny
in-memory `Map<string, string>` of cookie name -> value, populated from
`Set-Cookie` response headers via `Headers.getSetCookie()` (available on
the Node versions this project targets), and replays them as a single
`Cookie` header on every subsequent request. It logs in lazily on first
use and caches the resulting session; a login failure is not cached, so
the next call will retry the login rather than fail forever.
