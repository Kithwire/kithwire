# Contributing to Kithwire

Kithwire is a generic chat framework for channels, messages, participants, and files. Business meaning, such as who a participant is or what a channel is for, belongs to the product that uses it. For this reason, maintainers reject changes that add product concepts to the framework. Read [CONTEXT.md](CONTEXT.md) for the terms that code, documentation, and reviews use.

All contributors must follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes, and never in a public issue or pull request. We accept contributions under the [Apache License 2.0](LICENSE).

## Before you start

Open an issue before you add any of these items:

- A wire frame
- A REST or Admin API endpoint
- A migration
- A dependency
- A public SDK export

For a small fix or a documentation correction, open a pull request directly.

## Prerequisites

- Node.js 24.9.0 or later, because the gateway needs `shouldUpgradeCallback`. `.nvmrc` pins the version that CI uses.
- pnpm 9.15.4 (`packageManager` in the root `package.json`).
- Docker with Compose, for Postgres 16 and RustFS.
- For the native SDKs only: JDK 17 for `packages/android` and Xcode for `packages/ios`. On Linux, Swift 6 builds `KithwireChat` alone.

## Set up

[docs/getting-started.md](docs/getting-started.md) explains each of these steps:

```bash
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs         # writes a private .env; keeps the values an existing one has
docker compose up -d --wait postgres rustfs
pnpm db:migrate
pnpm rustfs:setup
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo
pnpm example:services                    # leave running: gateway on :3100, demo session backend on :3001
```

Run these commands in a second terminal:

```bash
pnpm seed                                # writes the ignored examples/seed-output.json and seed-public.json
pnpm build
```

The example apps read `examples/seed-public.json` at runtime, and `next build` in `@kithwire/example-web` also checks this file. Run `pnpm seed` before you run or build the examples. The seed is not necessary for `pnpm verify:fast`, `pnpm typecheck`, `pnpm test:unit`, or `pnpm --filter './packages/*' build`. These commands work on a fresh clone.

## Checks

Run these checks before you open a pull request. CI runs the same commands from `.github/workflows/ci.yml`. During development, `pnpm verify:fast` gives a quick result without Docker, Postgres, or RustFS.

```bash
pnpm verify:fast          # lint + typecheck + DB-free unit tests + design/docs/conformance/OpenAPI checks
pnpm lint                 # Biome, every workspace and scripts/
pnpm build                # before full typecheck/test: consumers read core's built declarations
pnpm typecheck            # incremental tsc per package, tests included
pnpm test:unit            # DB-free Vitest unit tests across every workspace (no Docker required)
pnpm test                 # full Vitest suite in every workspace: gateway integration tests need Postgres & RustFS
pnpm docs:build           # builds docs/site/dist and checks internal guide links
pnpm conformance:check    # checks the generated native fixtures and schemas
pnpm openapi:check        # checks packages/gateway/openapi.json and server generated types
pnpm design:check         # generated themes and contrast results are current
pnpm test:scripts         # node --test scripts/test/*.test.mjs scripts/native/*.test.mjs
```

### What each workspace's tests need

Run one workspace with `pnpm --filter <name> test`.

| Workspace | Needs |
| --- | --- |
| `@kithwire/chat-core`, `@kithwire/chat-react`, `@kithwire/chat-react-native`, `@kithwire/console` | Only `pnpm install` and a built core |
| `@kithwire/example-shared`, `@kithwire/example-scripts`, `@kithwire/example-web`, `@kithwire/example-eve-channel`, `@kithwire/example-react-native` | Nothing. On a fresh clone, the React Native test config supplies a fallback seed |
| `@kithwire/gateway` | `test:unit` needs nothing. `test` and `test:integration` need Postgres, RustFS, a migrated database, and a superuser role |
| `@kithwire/server` | `test:unit` needs nothing. `test` and `test:integration` need Postgres |
| `@kithwire/load` | Nothing. The Postgres lock probes run only when you set `TEST_DATABASE_URL` |

At the root, `pnpm test` runs every suite. Start Postgres and RustFS and apply the migrations first, because the gateway and server integration suites need them.

Gateway tests use real Postgres and RustFS. They never mock the database, because their purpose is to prove real `LISTEN`/`NOTIFY` behavior. **These tests `DELETE` all rows in the domain tables.** Use a disposable database for them. Never use a database that holds data you want to keep, or the database of a load run:

```bash
docker compose exec postgres psql -U kithwire -c 'CREATE DATABASE kithwire_test'
export TEST_DATABASE_URL=postgres://kithwire:kithwire@localhost:5432/kithwire_test
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
pnpm --filter @kithwire/gateway test
```

`TEST_DATABASE_URL` defaults to `postgres://kithwire:kithwire@localhost:5432/kithwire`, which is the development database. The role must be a superuser, because the delivery fixture skips triggers and renames tables. The suites run in sequence and share one database, so two concurrent runs need two databases.

To select another S3-compatible server, set `TEST_S3_ENDPOINT`, `TEST_S3_ACCESS_KEY`, `TEST_S3_SECRET_KEY`, and `TEST_S3_BUCKET`. The defaults are local RustFS, `rustfsadmin`, and `kithwire-uploads`. If the database is not available, the run fails in one second. The suite never skips a test silently.

Property and model tests use a fixed seed and a small budget on every run. For a longer run, use `FUZZ_RUNS=20000 FUZZ_SEED=random pnpm test`. For the nightly fuzz suites of the gateway, run `pnpm --filter @kithwire/gateway test:fuzz`. If a run finds a counterexample, commit it as a named regression test together with the fix.

Run the native SDK tests:

```bash
packages/android/gradlew -p packages/android :chat-core:test :chat-ui:testDebugUnitTest
swift test                                # KithwireChat; the UI and loopback suites need macOS and xcodebuild
```

[docs/contributing/testing.md](docs/contributing/testing.md) describes the test helpers and the scope of each suite.

## Conventions

[docs/contributing/conventions.md](docs/contributing/conventions.md) defines the rules for naming, file layout, error handling, and reviews. [AGENTS.md](AGENTS.md) summarizes the architecture, the invariants, and the verification workflow. These rules decide most reviews:

- Wire data uses `snake_case`. Validate it at the boundary and never cast raw JSON. Use `decodeServerFrame` for server frames and the normalizers for REST bodies.
- Tests assert outcomes: frames on the wire, HTTP responses, and rows in Postgres. Never assert calls to an internal mock. Do not use fixed sleeps or conditional assertions.
- `@kithwire/chat-react-native` has no build step. Consumers load its TypeScript source directly.
- The framework contains no product concepts. Channel `type` and participant `role` stay free-form strings.

### Generated files

Scripts generate three sets of tracked files. Change the source, run the generator, and commit the output in the same pull request. CI fails if a generated file does not match its source.

- **Conformance fixtures and schemas:** Run `pnpm conformance:generate` after you change `packages/core/src/protocol/`, the gateway frame schemas, or the reducer. The command updates `packages/core/conformance/` and the resource files in the Swift and Kotlin SDKs. These files hold all SDKs to one wire contract.
- **OpenAPI:** Run `pnpm openapi:generate` after you change `packages/gateway/src/rest/api/`. The command updates `packages/gateway/openapi.json` and `packages/server/src/generated/admin-api.ts`.
- **Themes:** Run `pnpm design:generate` after you change the design tokens or their mapping.

Never edit a generated file by hand.

### Effect in the gateway

The gateway is one Effect 4 program, but most published articles describe Effect 3. Before you use an Effect API:

1. Run `pnpm effect:source`. This command puts the pinned Effect source in the ignored `repos/effect` folder.
2. Find the API in `LLMS.md`, then in `ai-docs/src`, then in the module source and its tests. Follow the pattern that you find.

If an API is not in `repos/effect`, it does not exist in the version that Kithwire uses. The pnpm `catalog:` pins each Effect package to one exact version. Do not add an Effect package with a version range, and do not import `effect/unstable/*`. The "Effect" section in [docs/contributing/conventions.md](docs/contributing/conventions.md) contains the other rules.

### Migrations

Add a new numbered file in `packages/gateway/sql/`. Never edit the SQL of a released migration. The runner applies migrations in lexical order, each in its own transaction, and records them in `schema_migrations`.

## Commits and pull requests

- Write commit subjects in the imperative mood and state the outcome, such as "Refuse upgrades past the setup limit". Keep each commit to one logical change that passes all checks.
- Open one pull request for each change, against `master`. Push fixes for review comments to the same branch.
- With a bug fix, include a test that fails without the fix. With new behavior, include tests of its outcome.
- Update the documentation that your change makes incorrect:
  - `CHANGELOG.md`, under "Unreleased", for changes that affect consumers or operators. Mark breaking changes.
  - `docs/protocol.md` for wire changes.
  - The related integration guide.
- Complete the pull request template. State what changed, why it changed, how you verified it, and what you could not verify.
- Never commit secrets, `.env` files, seed output, or build output. Test credentials must be clearly fake, or the test must generate them.

The maintainer reviews pull requests when time permits. CI must pass before a merge.
