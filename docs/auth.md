# Auth module — implementation notes

See DESIGN.md §7 for the system-level OAuth design and the OAuth-vs-bot
mode selection. This doc covers implementation detail specific to
`src/auth/*` and `src/wikibase/authenticatorFactory.ts`.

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
  `/auth/callback`, DESIGN.md doesn't call this out explicitly but it's
  standard OAuth-redirect hygiene and costs nothing).
- `src/auth/middleware.ts` — `requireAuth`/`attachUser`, and the shared
  `resolveUser()` they're both built on. This is also where the
  transparent access-token refresh (DESIGN.md §7 step 8) happens: a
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
