# Legacy AWS Account

PawsitiveMileage runs in the account `376784708284`. An older copy of the app still exists in the account `817281265012`, the AWS Organization's management account. Nobody uses it, and it can be removed with the [teardown](#teardown) steps below.

| In `817281265012` | State |
|---|---|
| Production stacks (`PawsitiveMileage-production-*`) | Deployed but frozen: every Lambda function has a reserved concurrency of 0, so every API call fails |
| Staging stacks (`PawsitiveMileage-staging-*`) | Deployed and not frozen, but unused |
| `pawsitivemileage.bourbonlab.net` | A CloudFlare redirect rule returns a 301 to the same path on https://pawsitivemileage.app. Requests never reach AWS |
| `pawsitivemileageapi`, `pawsitivemileagestaging`, `pawsitivemileageapistaging` (`.bourbonlab.net`) | Still point at the old resources; not redirected |

**Never deploy to this account or create resources in it.** `deploy.sh` refuses to run with its credentials.

## The migration lock

The SSM parameter `/pawsitivemileage/production/migration/cutover-complete` in `376784708284` marks production as live. While it exists, `migrate` in [cli/src/migrate-account.ts](../cli/src/migrate-account.ts) refuses to run against production.

**Never delete it.** `migrate` makes its target an exact copy of the old account, so running it again would wipe live data. Staging has no lock: don't run `migrate` there either, because it would replace the staging data.

## Teardown

This removes everything PawsitiveMileage has in the legacy account. Run every command against that account (`--profile bourbonlab-root --region us-east-1`).

Delete the stacks with CloudFormation. Don't use `cdk destroy`: the CDK code in `main` targets `376784708284`.

**Don't delete:**
- **The `*.bourbonlab.net` ACM certificate.** Other CloudFront distributions and load balancers in the account use it.
- **The `CDKToolkit` stack.** Other apps in the account may use it.
- **Anything not prefixed `pawsitivemileage` / `PawsitiveMileage`.** The account hosts other workloads.

### 1. Check that nothing uses it

API Gateway `Count` for `pawsitivemileage-production-api` is near zero.

### 2. Archive the old production data (optional)

Deleting a table also deletes its point-in-time recovery history. On-demand backups survive, so take one per table first:

```bash
export AWS_PROFILE=bourbonlab-root AWS_REGION=us-east-1
for t in users vehicles fillups maintenance schemas sharing; do
  aws dynamodb create-backup --table-name pawsitivemileage-$t-production --backup-name pre-teardown-$t-$(date +%F)
done
```

### 3. Delete the stacks

In dependency order: Frontend, Api, Auth, Database, Storage.

```bash
for env in staging production; do
  for s in Frontend Api Auth Database Storage; do
    aws cloudformation update-termination-protection --no-enable-termination-protection --stack-name PawsitiveMileage-$env-$s 2>/dev/null
    aws cloudformation delete-stack --stack-name PawsitiveMileage-$env-$s
    aws cloudformation wait stack-delete-complete --stack-name PawsitiveMileage-$env-$s
  done
done
```

Staging resources are deleted with their stacks; the buckets empty themselves.

### 4. Delete what production keeps

Production resources use `RETAIN`, so they survive stack deletion. Remove them by hand:

| Resource | Names |
|---|---|
| DynamoDB tables | `pawsitivemileage-{users,vehicles,fillups,maintenance,schemas,sharing}-production` |
| S3 buckets (empty first: `aws s3 rm s3://<bucket> --recursive`) | `pawsitivemileage-production-{photos,exports,frontend}` |
| Cognito user pool | `pawsitivemileage-production-userpool`. Deleting it also removes its `pmileage-production` domain |
| CloudWatch log groups | `/aws/lambda/pawsitivemileage-production-*` |

### 5. Remaining loose ends

- **Secrets Manager:** delete `pawsitivemileage/google-oauth-client-secret` in the legacy account.
- **Google OAuth client:** remove the `https://pmileage-{staging,production}.auth.us-east-1.amazoncognito.com` origins and their `/oauth2/idpresponse` redirect URIs.
- **CloudFlare, bourbonlab.net zone:**
  - `pawsitivemileage.bourbonlab.net`: change it to `AAAA 100::` (**proxied**), CloudFlare's no-origin placeholder. The redirect rule only runs on proxied traffic, so the record has to stay.
  - `pawsitivemileageapi`, `pawsitivemileagestaging` and `pawsitivemileageapistaging`: delete them.
  - Keep the redirect rule.
- **Local files:** delete `.env.old-account`. `~/.pawsitivemileage-migration/` maps old user IDs to new ones and contains emails; delete it if you don't need the record.
- **Repo:** `migrate-account.ts`, `parity-check.ts` and `cli/src/migrate/` have no use once the account is empty, and neither does this document. Keep the lock parameter as long as `migrate-account.ts` exists.
