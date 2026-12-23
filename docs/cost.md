# PawsitiveMileage — AWS Cost Estimate

At 1,000 monthly active users, production costs **about $1/month** within AWS's always-free allowances, and **about $18/month** at list price. Cognito is $15 of the list price.

- **Region:** us-east-1
- **Account:** `376784708284`, which runs only this app, so its bill is the app's cost
- **Prices:** on-demand, from the [AWS Price List](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/price-changes.html), December 2026
- **Scope:** production. Staging has the same resources with very little usage, and both environments use one Secrets Manager secret, so it adds almost nothing.

This is an estimate from assumed usage, not a bill.

## Infrastructure

Per environment:

| Category | Resource | Quantity | Configuration |
|---|---|---|---|
| Compute | Lambda functions | 13 | 256 MB, 30 s timeout, Node.js 24.x, X-Ray active |
| API | API Gateway v2 (HTTP API) | 1 | JWT authorizer, CORS, custom domain |
| Database | DynamoDB tables | 7 | On-demand. PITR on the 6 data tables; the idempotency table has a 24-hour TTL and no PITR |
| Database | DynamoDB GSIs | 6 | Users, Vehicles, Fillups (2), Maintenance, Sharing |
| Storage | S3 buckets | 3 | Frontend (including the Android APK in production), Photos, Exports (7-day lifecycle) |
| CDN | CloudFront distribution | 1 | OAC, TLS 1.2, `/photos/*` from the photos bucket |
| Auth | Cognito user pool | 1 | Essentials tier, Google sign-in, custom domain; web, Android and CLI clients |
| Logs | CloudWatch log groups | 13 | Kept 3 months in production, 1 week in staging |

Shared by both environments: one Secrets Manager secret (the Google OAuth client secret) and one ACM certificate.

There is no CloudWatch dashboard and there are no alarms. Enabling the optional Monitoring stack (`-c enableMonitoring=true`) adds a dashboard at $3/month, or nothing within the three free dashboards.

## Usage assumptions (1,000 monthly active users)

| Metric | Estimate | Basis |
|---|---|---|
| API requests and Lambda invocations | 50,000/month | 50 per user |
| Lambda duration | 200 ms average | CRUD plus a DynamoDB round trip |
| DynamoDB reads / writes | 500,000 RRU / 100,000 WRU per month | 10 reads and 2 writes per request |
| DynamoDB data | 1 GB | |
| S3 storage | 5 GB | Nearly all photos and receipts |
| S3 PUT / GET | 2,000 / 20,000 per month | Uploads and exports / CloudFront cache misses |
| CloudFront | 500,000 requests, 10 GB per month | |
| Logs | 1 GB/month | Structured JSON |

## Monthly cost

| Service | Calculation at list price | List price | With always-free allowances |
|---|---|---|---|
| Cognito | 1,000 MAU × $0.015 (Essentials) | $15.00 | $0.00 (first 10,000 MAU) |
| CloudFront | 500,000 HTTPS requests × $0.01/10K + 10 GB × $0.085 | $1.35 | $0.00 (10M requests, 1 TB) |
| CloudWatch Logs | 1 GB ingested × $0.50 + 3 GB kept × $0.03 | $0.59 | $0.00 (5 GB) |
| DynamoDB | 0.5M RRU × $0.125/M + 0.1M WRU × $0.625/M + 1 GB × $0.25 + 1 GB PITR × $0.20 | $0.57 | $0.32 (25 GB of storage) |
| Secrets Manager | 1 secret × $0.40 | $0.40 | $0.40 |
| X-Ray | 50,000 traces × $5/M | $0.25 | $0.00 (100,000 traces) |
| S3 | 5 GB × $0.023 + 2,000 PUT × $0.005/1K + 20,000 GET × $0.0004/1K | $0.14 | $0.14 |
| Lambda | 50,000 requests × $0.20/M + 2,500 GB-s × $0.0000166667 | $0.05 | $0.00 (1M requests, 400,000 GB-s) |
| API Gateway | 50,000 requests × $1.00/M | $0.05 | $0.05 |
| ACM | Public certificate | $0.00 | $0.00 |
| **Total** | | **$18.40** | **$0.91** |

The allowances are shared by every account in the AWS Organization, so other workloads there can use them up.

## Scaling

The same assumptions per user:

| Monthly active users | List price | With always-free allowances |
|---|---|---|
| 100 | ~$2 | ~$0.50 |
| 1,000 | ~$18 | ~$1 |
| 5,000 | ~$90 | ~$4 |
| 10,000 | ~$180 | ~$11 |

- Above 10,000 users, Cognito dominates: each further active user costs $0.015 a month.
- The only fixed cost is the secret ($0.40). Everything else is billed by use and costs nothing when idle, apart from stored data.
