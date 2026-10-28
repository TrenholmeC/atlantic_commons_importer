# Wikibase API client

`src/wikibase/apiClient.ts` wraps `${WIKIBASE_BASE_URL}/w/api.php`. See
DESIGN.md §3/§5.2/§6 for where it fits; this doc covers implementation
details that don't belong in the system-level overview.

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
DESIGN.md's original project-layout sketch listing one — the cache turned
out small enough (a `Map` + TTL check) to live directly in
`apiClient.ts` next to the method that uses it, rather than as its own
module. DESIGN.md §10 has been updated to reflect this.

## Why `datatype` is on `PropertyMetadata`

`getPropertyMetadata()` also returns the property's real on-wiki
`datatype` (straight off the `wbgetentities` response), not just the
formatter-URL/format-regex values DESIGN.md §5.2 originally called out.
The resolver (`src/resolver/itemResolver.ts`) uses this for the live
datatype double-check described in DESIGN.md §4 ("the server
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

## Cookie handling for bot-password auth

Node's native `fetch` (undici) has no automatic cookie jar.
`BotPasswordAuthenticator` (`src/wikibase/authenticator.ts`) keeps a tiny
in-memory `Map<string, string>` of cookie name -> value, populated from
`Set-Cookie` response headers via `Headers.getSetCookie()` (available on
the Node versions this project targets), and replays them as a single
`Cookie` header on every subsequent request. It logs in lazily on first
use and caches the resulting session; a login failure is not cached, so
the next call will retry the login rather than fail forever.
