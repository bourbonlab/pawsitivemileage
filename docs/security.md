# PawsitiveMileage — Security

How the deployed app is protected, and the [accepted risks and open items](#accepted-risks-and-open-items). It covers the API, infrastructure, web app, Android app, `pm` and the deployment pipeline.

## Sign-in

- **Cognito with Google** as the only identity provider. API Gateway's JWT authorizer checks every request except `GET /v1/meta`, so handlers never see an unauthenticated request.
- **Three public app clients** (web, Android, `pm`) use the authorization code flow with PKCE and have no secret.
- **Scopes** are `openid email profile` for every client. None has `aws.cognito.signin.user.admin`: with it, a user's token could change their own email through Cognito, and shares are granted by email. For the same reason the web app reads the name and email from the ID token.
- **Verified emails only:** Google's `email_verified` is mapped into the token. The API refuses (403) to create a profile when the ID token or `/oauth2/userInfo` says the email is unverified.
- **The user pool** has self sign-up off, and deletion protection on in production.
- **Token storage:** the web app uses Amplify's browser storage. Android encrypts tokens with an Android Keystore key and excludes them from backups. `pm` writes them to files only the user can read (0600).

## Access control

- **Vehicles:** every operation on a vehicle goes through `requireVehicle()` (`api/src/lib/vehicleAccess.ts`). It allows the owner, or a share whose permission covers the action. Without any access the answer is a 404, the same as for a vehicle that doesn't exist, so IDs can't be probed. A test runs every vehicle route against every share permission.
- **Admin routes** check `isAdmin` on the caller's profile in DynamoDB, in `serve()` (`api/src/lib/serve.ts`). Only an admin can change the flag.
- **Shares** are granted by email without saying whether the email has an account, so sharing can't be used to discover users.
- **IAM:** each Lambda function can use only the tables and buckets it needs, read-only where possible ([README](../README.md#lambda-functions)).

## Input

- **Request bodies** are limited to 64 KB (`parseBody()`), and validated against the API contract: required fields, types, ranges, coordinates, dates and text lengths. A few text fields have no length limit of their own, only the body limit: vehicle nickname and fuel type, and a maintenance record's location, station name and address.
- **CSV imports** must be the vehicle owner's own `csv-import` upload for that vehicle, and at most 10 MB, checked before the file is read. Every row must meet the contract's length limits; a row that doesn't is skipped with the reason. The file is deleted once every valid row is stored.
- **CSV exports** prefix text that a spreadsheet would run as a formula (starting with `=`, `+`, `-`, `@`, tab or carriage return) with a single quote.
- **Throttling:** API Gateway allows 50 requests per second with a burst of 100, across all users.

## Files

- **Uploads** go straight to S3 through presigned PUT URLs valid for 15 minutes. The URL signs `Content-Type` (images, PDF, Word, CSV) and `Content-Length` (at most 10 MB), so S3 rejects any other type or size.
- **Keys** are built by the API as `{ownerUserId}/{vehicleId}/{uploadType}/{ulid}-{filename}` with a sanitized filename. A photo or receipt key submitted on a record must be under that vehicle's own prefix, so a record can't point at, or later delete, another user's file.
- **Buckets** block all public access and use S3-managed encryption. CloudFront reads them through Origin Access Control.
- **Exports** are downloaded through presigned URLs and deleted after 7 days.
- **Unused files** are deleted: a record's files with the record, files taken off a record, and a vehicle photo that is replaced or removed. This happens only after the change is saved; if S3 refuses, the failure is logged and the file stays until the account is deleted. CloudFront may keep serving a copy of a deleted photo that was viewed recently, for up to a day.

## Web

CloudFront adds these headers to every response:

| Header | Value |
|---|---|
| `Content-Security-Policy` | `default-src 'self'`; connections only to the API, the photos bucket, Cognito and Cloudflare Web Analytics; images also from OpenStreetMap tiles; `frame-ancestors 'none'`. Scripts: see [F-17](#f-17-inline-scripts-and-photo-urls) |
| `Strict-Transport-Security` | One year, including subdomains |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |

- CloudFront requires TLS 1.2 or later and redirects HTTP to HTTPS. CloudFlare's proxy sits in front in Full (Strict) mode.
- CORS allows only the frontend's own domain in production. Staging also allows `http://localhost:5173`.
- `'unsafe-eval'` is off. The web app runs zod in jitless mode (`web/index.html`), so validation never needs `new Function`.

## Data

- **Backups:** the six data tables have point-in-time recovery (35 days) in both environments. The photos bucket isn't versioned or backed up.
- **Deletion safeguards in production:** tables, buckets, the user pool and log groups are kept if their stack is deleted, and the Database and Storage stacks have termination protection.
- **Account deletion** removes the user's shares in both directions, vehicles, fill-ups, maintenance, files, exports, profile and finally the Cognito user. A new account with the same email inherits nothing. Database backups keep deleted data for up to 35 days and logs for 90 days.
- **Logs** are structured JSON with the request ID, user ID and handler. Tokens aren't logged, and production logs leave out stack traces.

## Secrets and deployment

- **The Google client secret** is in Secrets Manager. CDK resolves it at deploy time, so it isn't in `.env`, CDK context, command lines or templates.
- **`.env`** is git-ignored; `.env.example` has placeholders only.
- **No AWS keys in GitHub:** deploys use OIDC with one role per environment, which only a job in that GitHub environment, running from `main`, can assume. Pull requests get no AWS access. Production deploys wait for approval ([ci-cd.md](ci-cd.md#how-github-reaches-aws)).
- **Account pinning:** every stack is pinned to its account, and `deploy.sh` stops if the credentials are for another one.
- **Dependencies:** `npm audit` for high and critical advisories runs on every PR and before every deploy as its own check. In `deploy.sh` it only warns. Renovate proposes updates once they are a week old, and security fixes immediately. GitHub Actions are pinned to commit hashes.

## Accepted risks and open items

| ID | Item | Status |
|---|---|---|
| [F-08](#f-08-no-admin-audit-trail) | No dedicated audit trail for admin actions | Open |
| [F-12](#f-12-no-iam-approval-prompt-on-deploy) | No IAM approval prompt on deploy | Accepted risk |
| [F-14](#f-14-table-names-ignore-the-resource-prefix) | Table names ignore the resource prefix | Open |
| [F-17](#f-17-inline-scripts-and-photo-urls) | The CSP allows inline scripts; photos are readable by URL | Open |
| [F-21](#f-21-no-alarms) | No alarms | Open |

### F-08: No admin audit trail

Granting admin rights and changing maintenance schemas is recorded only in the application log, which is kept for 90 days in production and doesn't include the previous value. A dedicated record would hold the actor, action, target, old and new value, and time.

### F-12: No IAM approval prompt on deploy

`deploy.sh` runs CDK with `--require-approval never` in every environment, and each GitHub deploy role is effectively an account administrator through the CDK bootstrap roles.

- **Why it's accepted:** the account `376784708284` holds only this app, so a bad IAM change can't reach anything else, and deploys run without a terminal to prompt.
- **Compensating control:** IAM changes are reviewed in the PR. For a change to `infra/`, check `cdk diff --security-only` before approving production.

### F-14: Table names ignore the resource prefix

Tables are named `pawsitivemileage-{entity}-{env}` instead of using `RESOURCE_PREFIX`, so two deployments in one account and environment would collide. Changing it means creating new tables and moving the data.

### F-17: Inline scripts and photo URLs

- **Inline scripts:** `script-src` includes `'unsafe-inline'`, which weakens the CSP's protection against injected scripts. `web/index.html` has one inline script, which sets the theme before the first paint and configures zod. Removing `'unsafe-inline'` means moving that script to a file or allowing its hash. `https://static.cloudflareinsights.com` is allowed for the Cloudflare Web Analytics beacon that the proxy injects.
- **Photos:** `/photos/*` needs no sign-in, so anyone who has a photo's or receipt's URL can open it. The URLs contain the owner's user ID, the vehicle ID and, for most files, a ULID, so they are hard to guess, but anyone with access to the vehicle can see and pass them on. CloudFront signed URLs or cookies would close this.

### F-21: No alarms

Nothing notifies anyone about API errors, latency or failing functions. The optional Monitoring stack is a dashboard only, and isn't deployed.
