## What and why

<!-- State what changes for a user, operator, or contributor, and give the reason. Link the issue. -->

## How it was verified

<!-- List the commands you ran and what they showed. State what you could not run or verify. -->

## Checklist

- [ ] `pnpm lint`, `pnpm build`, `pnpm typecheck`, and the tests of each changed workspace pass
- [ ] A bug fix has a test that fails without the fix, and new behavior has tests of its outcome
- [ ] Protocol, frame schema, or reducer change: I ran `pnpm conformance:generate` and committed the output
- [ ] REST or Admin API change: I ran `pnpm openapi:generate` and committed `packages/gateway/openapi.json` and `packages/server/src/generated/admin-api.ts`
- [ ] Design token change: I ran `pnpm design:generate` and committed the updated theme files
- [ ] Gateway code uses only Effect APIs that I found in `repos/effect` (`pnpm effect:source`)
- [ ] `CHANGELOG.md` ("Unreleased") and the affected docs are up to date, and breaking changes are marked
- [ ] The diff contains no secrets, `.env` files, seed output, or build output

<!-- Report vulnerabilities privately, as SECURITY.md describes. Do not start with a fix in a public pull request. -->
