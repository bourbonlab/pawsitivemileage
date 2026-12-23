# PawsitiveMileage

Serverless vehicle fuel and maintenance tracker. npm-workspaces monorepo:
- `web/`: React + Vite SPA
- `api/`: Lambda handlers
- `infra/`: AWS CDK
- `cli/`: admin tooling
- `pm/`: `pm`, the user-facing command line on the SDK (PKCE sign-in, fill-ups, maintenance, exports)
- `android/`: Android app (Kotlin, Compose, Gradle). Its API client is generated from `packages/contracts/openapi.json` at build time, so contract changes reach it with the next build. Needs JDK 17 + Android SDK 37.2 ([android/README.md](android/README.md)); it's built by the Android workflow, not `npm test`. It isn't on Google Play yet, so production deploys build, sign and publish the APK on the site (footer phone icon; docs/ci-cd.md). Test on the **staging** flavor only: never write test data to production.
- `packages/sdk/`: typed TypeScript client built from the contract: `createClient({ baseUrl, getToken })`, one method per operation
- `packages/contracts/`: the API contract (zod schemas + route table), the single source of truth for requests and responses. See [docs/api-contract.md](docs/api-contract.md). When you change an endpoint:
  - update its contract
  - regenerate the OpenAPI document and [docs/api-reference.md](docs/api-reference.md) with `npm run openapi -w @pawsitivemileage/contracts`
  - run `npm test -w @pawsitivemileage/contracts`. Its tests fail if the route table and `api-stack.ts` disagree, or if the committed `packages/contracts/openapi.json` or `docs/api-reference.md` is stale.

[README.md](README.md) is the full reference for architecture, API routes and environment variables.

## AWS accounts — read before deploying

| | Account | CLI profile | Domains |
|---|---|---|---|
| **Current** (all environments) | `376784708284` | `pawsitivemileage` | `pawsitivemileage.app` (+ `api.`, `auth.`), `staging.pawsitivemileage.app` (+ `api-staging.`, `auth-staging.`) |
| Legacy (unused copy of the app) | `817281265012` (Organization management account) | `bourbonlab-root` | `pawsitivemileage.bourbonlab.net` (redirects to `pawsitivemileage.app`) |

- **Never deploy to, or create resources in, the legacy account.** Every stack is pinned to `AWS_ACCOUNT_ID_<ENV>` and `deploy.sh` aborts if the active credentials don't match.
- **Never delete the SSM parameter `/pawsitivemileage/production/migration/cutover-complete`, and never run `migrate`** (`cli/src/migrate-account.ts`): it replaces the target's data with the legacy copy, so it would wipe real data. The parameter is what makes it refuse on production.
- Removing the legacy copy follows [docs/legacy-account.md](docs/legacy-account.md#teardown), and only when the user asks.
- All stacks run in `us-east-1`. Certificates must be in us-east-1.

## Commands

```bash
npm test                              # all workspaces (contracts, sdk, api, web, cli, pm, infra)
npm run lint --workspaces --if-present  # tsc --noEmit per workspace; must be clean
npm run audit                         # npm audit --audit-level=high
./deploy.sh                           # install, build, test, CDK synth (staging) — no deploy
./deploy.sh --stage                   # deploy staging
./deploy.sh --prod --yes              # deploy production
```

- **Merging to `main` deploys.** GitHub Actions deploys staging on every push to `main`, then production after approval in the `production` environment ([docs/ci-cd.md](docs/ci-cd.md)). PRs run lint, tests, build and synth. Local `./deploy.sh --stage` / `--prod` still work.
- **Standard flow: push, open the PR and merge it** once lint and tests pass locally and the PR checks are green; no separate go-ahead is needed. Staging is where post-merge issues get caught; fix them in a follow-up PR. Production approval in GitHub is the user's step, never Claude's.
- Deploys take 3–5 minutes; run them in the background. A deploy only changes what differs from what's deployed ([docs/ci-cd.md#what-a-deploy-changes](docs/ci-cd.md#what-a-deploy-changes)); keep the builds deterministic so that keeps working.
- Deploys run without an interactive IAM approval prompt (`--require-approval never`), because the account is dedicated to this app. So **review IAM changes in the PR**: for changes to `infra/`, check `cdk diff --security-only` before deploying to production (accepted risk F-12 in [docs/security.md](docs/security.md)).
- After infra changes, run `./deploy.sh` with no args first, to catch synth errors before deploying.
- The GitHub deploy roles (`infra/lib/stacks/github-access-stack.ts`) are a separate CDK app, deployed by hand, never by CI. After changing `.env`, re-run `./setup-github.sh` so the GitHub environments match.

## Git workflow

- Work on feature branches from `main`, prefixed `feat/`, `fix/`, `refactor/`, `chore/` or `docs/`. Don't commit to `main` unless asked.
- Use conventional commits (`feat: …`, `fix: …`) with the summary under 72 characters, and bullet points in the body for multi-file changes.
- **PR titles set the release version** (a check enforces the format): the title becomes the merge commit, and each merge to `main` is released as the next semver (docs-only merges don't deploy and ship with the next release): `feat` → minor, `type!:` or `BREAKING CHANGE:` → major, anything else → patch ([docs/ci-cd.md#versioning](docs/ci-cd.md#versioning)).
- Before committing:
  - lint must be clean
  - tests covering the change must pass
  - include related doc updates in the same commit
- The repo is on GitHub: `https://github.com/krhanrahan/pawsitivemileage` (public). Use the `gh` CLI:
  ```bash
  git push -u origin feat/short-description
  gh pr create --title "feat: description" --head feat/short-description --base main
  gh pr merge <number> --merge --delete-branch
  git checkout main && git pull origin main
  ```
- `#N` references in commit messages and code comments from before October 2026 (`#1`–`#31`) are from an older repo, not GitHub issues.
- Never create a repo named `bourbonlab/pawsitivemileage`: GitHub redirects that old name here, and a new repo would end the redirect.
- Dependency updates come from Renovate as weekly grouped PRs ([docs/ci-cd.md#dependency-updates](docs/ci-cd.md#dependency-updates)). Don't bump packages by hand unless asked.

## Keep docs in sync

When a change affects project structure, API routes, commands, environment variables, dependencies or other documented behavior, update [README.md](README.md) and the relevant file in [docs/](docs/) in the same change. Skip doc updates for internal-only changes.

Docs describe what is deployed now. Don't add history, change logs, dates of past changes or "fixed in" notes; git and the GitHub releases have those.

## Conventions worth knowing

- **User ID:** the Cognito `sub` (`getUserId` in `api/src/lib/auth.ts`). It appears in DynamoDB keys and GSIs, and as the first segment of photo-bucket keys (`{ownerUserId}/{vehicleId}/{uploadType}/{ulid}-{filename}`; some stored keys lack the ULID). Files are always stored under the **vehicle owner's** ID, even when a shared user uploads them. Validate submitted keys against `ownerUserId` with `photoKeyFieldError` (`api/src/lib/s3.ts`).
- **Other IDs** are ULIDs. The only UUIDs the app writes are user IDs.
- **Handlers** export `serve(name, { operationId })` (`api/src/lib/serve.ts`), which does routing, sign-in and admin checks, validation and idempotency from the contract's route table. Operations receive typed input and throw `Failure(code, message)` for errors. Put new field rules in the contract, not in the handler. Request and entity types come from `@pawsitivemileage/contracts`.
- **Vehicle access:** every operation on a vehicle starts with `requireVehicle(userId, vehicleId, action)` (`api/src/lib/vehicleAccess.ts`); don't check owners or shares in a handler. A new vehicle route also needs a row in `api/tests/unit/vehicleAccess.test.ts`, which fails until it has one.
- **Fill-ups and maintenance records** are read and written only through `api/src/lib/records/` (transactions, conflict retries, metrics). Don't query or write those tables from a handler.
- **API tests** that go through a handler use the in-memory DynamoDB in `api/tests/helpers/`.
- **Web saves:** creates go through `useCreate` (`web/src/api/useCreate.ts`, which handles `Idempotency-Key`), edits send `ifMatch`, and forms show `<SaveError>` and stay open when a save is refused. Send `null` for a field the user emptied; leaving it out keeps the stored value.
- **zod imports:** use `import * as z from 'zod'`, never `import { z }`. The named import stops esbuild tree-shaking and bundles all of zod's locales, about 350 KB per Lambda.
- **API responses** are `{ data, requestId }` on success and `{ error, code, requestId }` on failure (`api/src/lib/response.ts`). The web client unwraps `data`.
- **Photos** are served by the frontend CloudFront at `/photos/<key>`. Uploads go straight to S3 through presigned PUT URLs.
- **Secrets** live in `.env` (git-ignored) and Secrets Manager. Never print or commit them.
