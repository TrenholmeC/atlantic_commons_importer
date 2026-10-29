# Authentication: MediaWiki OAuth

The full design for authentication, plus implementation notes specific to
`src/auth/*` and `src/wikibase/authenticatorFactory.ts`. DESIGN.md §7 has
just a brief pointer here.

Because any account on atlanticcommons.ca should be able to use the tool,
and edits must be attributable to the real editing user (not a shared
bot account), the service registers as an **OAuth 2.0 consumer** against
the wiki's `Extension:OAuth`.

## Flow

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

## Why not a shared bot account (by default)

A single bot account would require every user to be pre-approved and
would attribute all imports to one identity, losing per-user accountability
and bypassing the wiki's own block/rights model. OAuth-per-user keeps
Wikibase's own permissions and edit history authoritative, which is why
it's the default.

## Auth mode selection: OAuth-per-user vs. a configured bot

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

## Where each piece lives

- `src/auth/oauthClient.ts` — pure wrapper around MediaWiki's OAuth 2.0
  REST endpoints. No session/cookie state; every method takes what it
  needs as a parameter and returns plain data. This is what makes it easy
  to unit-test with a mocked `fetch` and no Express involved at all.
- `src/auth/sessionStore.ts` — typed get/set/clear/isExpired helpers over
  `req.session.oauth`. `express-session` itself is configured once, in
  `src/app.ts`; this module only adds the `SessionData.oauth` shape via a
  `declare module 'express-session'` augmentation, plus `oauthState` (the
  CSRF-protection nonce round-tripped through `/auth/login` ->
  `/auth/callback` — the flow above doesn't call this out explicitly but
  it's standard OAuth-redirect hygiene and costs nothing).
- `src/auth/middleware.ts` — `requireAuth`/`attachUser`, and the shared
  `resolveUser()` they're both built on. This is also where the
  transparent access-token refresh (flow step 8 above) happens: a
  session within `REFRESH_SKEW_MS` (60s) of expiry is refreshed
  proactively rather than waiting for a 401 from the wiki.
- `src/wikibase/authenticatorFactory.ts` — the one place `config.authMode`
  is actually branched on to decide *which* `WikibaseAuthenticator`
  backs a given request's writes. Deliberately separate from
  `src/auth/middleware.ts`: `requireAuth`/`attachUser` answer "is there a
  valid actor for this request" (always yes in bot mode, session-
  dependent in oauth mode), while this factory answers "what credential
  object do I hand `WikibaseApiClient.createItem()`" — those are
  different questions even though bot mode makes the first one trivial.

## Bot mode and `requireAuth`

In `WIKIBASE_AUTH_MODE=bot`, `resolveUser()` short-circuits to a synthetic
`{ username: config.bot.username, mode: 'bot' }` without looking at
`req.session` at all — there is no per-request identity to check, since
every write lands under the one configured bot account. This means
`requireAuth` never 401s in bot mode purely for "not logged in"; it's
effectively a no-op gate in that configuration. If a deployment wants bot
mode *and* still wants to restrict who can call `POST /api/items*`, that
needs a separate mechanism (e.g. a reverse-proxy auth layer or an API key
check) — this is out of scope for v1 and not implemented here.

## Why the OAuth client has no built-in retry/backoff

`exchangeCodeForToken`/`refreshToken`/`fetchProfile` fail fast (throw
`OAuthError`) rather than retrying internally. Retrying a `grant_type=
authorization_code` exchange is actively wrong (codes are single-use), and
retrying a profile fetch or refresh belongs at the call site, which has
better context on whether to retry, bounce the user to `/auth/login`, or
surface an error — see `resolveUser()`'s refresh-failure handling for the
one place this project currently makes that call.
