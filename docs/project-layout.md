# Tech stack & project layout

The full stack rationale and directory tree. DESIGN.md §10 has just a
brief pointer here — this file is the authoritative detail.

- **Runtime**: Node.js (LTS), TypeScript, strict mode.
- **Framework**: Express.
- **Templating**: `eta` (lightweight, TS-friendly) for the server-rendered
  form.
- **Browser-side progressive enhancement**: hand-authored plain
  JavaScript under `public/js/` (not compiled from TypeScript) — the
  project has no browser bundler/build step, `tsc`'s `rootDir`/`outDir`
  only cover `src/`, and the scripts involved are small enough (clone a
  `<template>`; serialize a `<form>` to JSON and `fetch` it) that
  hand-written ES5-ish JS is simpler than introducing a bundler just for
  two files. Revisit if `public/js/` grows enough to want real typechecking.
- **OAuth**: a small internal client against MediaWiki's OAuth 2.0 REST
  endpoints (no heavy framework dependency needed — just `fetch` + token
  storage), falling back to `oauth-1.0a` if the wiki is on legacy OAuth.
- **Session store**: `express-session` + `connect-redis` in production,
  memory store in dev.
- **Validation**: hand-rolled per-datatype parsers (`docs/datatype-parsers.md`)
  plus a lightweight schema-shape validator (`zod`) for the item-schema
  JSON files themselves and for top-level request shape (schema id
  present, labels object, etc.) before datatype-level parsing kicks in.
- **HTTP client to Wikibase**: native `fetch` (Node 18+), wrapped in
  `WikibaseApiClient`.
- **Testing**: `vitest` + `supertest` for route/integration tests; parser
  unit tests per datatype with recorded fixture responses for property
  metadata lookups (no live network calls in CI).

```
atlantic_commons_imports/
├── src/
│   ├── app.ts                     Express app wiring
│   ├── server.ts                  entrypoint
│   ├── config.ts                  env/config loading
│   ├── auth/
│   │   ├── oauthClient.ts
│   │   ├── sessionStore.ts
│   │   └── middleware.ts          requireAuth, attachUser
│   ├── schema/
│   │   ├── loadSchemas.ts
│   │   ├── schemaTypes.ts
│   │   └── schemas/*.json         item schema definitions
│   ├── i18n/
│   │   └── translations.ts        bilingual chrome strings + t()/ALL_STRINGS
│   ├── datatypes/
│   │   ├── types.ts
│   │   ├── registry.ts
│   │   ├── string.ts
│   │   ├── monolingualText.ts
│   │   ├── externalId.ts
│   │   ├── wikibaseItem.ts
│   │   ├── wikibaseProperty.ts
│   │   ├── quantity.ts
│   │   ├── time.ts
│   │   ├── globeCoordinate.ts
│   │   ├── url.ts
│   │   └── ... (one per remaining datatype)
│   ├── resolver/
│   │   ├── itemResolver.ts
│   │   └── dependencyGraph.ts
│   ├── wikibase/
│   │   ├── apiClient.ts           wbeditentity, wbsearchentities, wbgetentities
│   │   │                          (property-metadata cache lives here, not a
│   │   │                          separate file — see docs/wikibase-api-client.md)
│   │   ├── authenticator.ts       WikibaseAuthenticator: OAuthAuthenticator,
│   │   │                          BotPasswordAuthenticator (docs/auth.md)
│   │   └── authenticatorFactory.ts  picks one per config.authMode/request
│   ├── routes/
│   │   ├── api/
│   │   │   ├── schemas.ts
│   │   │   ├── items.ts
│   │   │   └── search.ts
│   │   ├── web/
│   │   │   └── formRoutes.ts
│   │   └── auth.ts
│   └── views/
│       ├── index.eta
│       ├── form.eta
│       ├── result.eta
│       └── error.eta
├── public/
│   ├── css/form.css
│   └── js/
│       ├── repeatable-field.js    repeat/remove a <template> value slot
│       ├── form-submit.js         serialize form -> POST /api/items via fetch
│       └── lang-switch.js         apply/store the UI language from localStorage
├── test/
├── DESIGN.md
├── docs/
├── package.json
└── tsconfig.json
```
