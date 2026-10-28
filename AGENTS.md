# AGENTS.md

Instructions for any AI agent (or human) working on this repository.

## 1. Follow the design doc

[`DESIGN.md`](./DESIGN.md) is the source of truth for this project's
architecture: the item-schema format, the datatype-parser interface, the
recursive item resolver, the OAuth flow, the API surface, and the project
layout. Before adding or changing anything, check `DESIGN.md` for the
relevant section and conform to it.

If an implementation need forces a deviation from `DESIGN.md` (a module
can't be built as specified, a better approach turns up, a requirement was
missing), **update `DESIGN.md` in the same change** so it keeps describing
the system as it actually is. Do not let the doc and the code drift apart.

`DESIGN.md` stays the system-level overview — it should not grow
module-by-module implementation detail over time. Documentation specific
to one module (e.g. a parser's edge cases, the resolver's internal data
structures, the Wikibase API client's quirks) belongs in a `docs/` folder
at the project root instead. Create or update a doc there as needed
whenever a module has detail worth writing down beyond what `DESIGN.md`
covers — there's no fixed list of required docs; add one when a module
warrants it.

## 2. Unit tests per module

Every module under `src/` (each datatype parser, the resolver, the
Wikibase API client, the auth client, each route file, etc.) must have a
corresponding unit test suite (`*.test.ts` colocated with the module or
under `test/` mirroring `src/`'s layout — match whatever convention the
repo has already established by the time you're reading this).

- When you **create** a module, create its unit tests in the same change.
- When you **modify** a module, run its existing unit test suite before
  considering the work done, and update/add tests to cover the change.
  A modification isn't finished until its tests pass.
- Datatype parsers in particular should have tests for: valid input,
  invalid input, and (where applicable) the ID-vs-URL normalization case
  for `external-id` and the existing-reference-vs-inline-creation cases
  for `wikibase-item`.

## 3. Integration tests across modules

In addition to unit tests, maintain integration tests that exercise how
modules compose — e.g. schema loading + parser registry + resolver
together producing a correct `wbeditentity` payload from a sample
submission, or the full form-submit-to-API path. Run the integration
suite whenever a change touches more than one module, or touches a module
other modules depend on (schema format, parser interface, resolver,
Wikibase API client).

## 4. Commit after finishing a module

Once work on a module (and its tests) is complete and the relevant test
suites pass, commit it as its own change before moving to the next piece
of work. Keep commits scoped to one module/feature at a time rather than
batching unrelated modules into a single commit — this keeps history
readable and makes it easy to bisect if a later module breaks something.

A module isn't "finished" for commit purposes until:

1. It matches `DESIGN.md` (or `DESIGN.md` was updated to match it).
2. It has unit tests, and they pass.
3. Any integration tests touching it pass.
