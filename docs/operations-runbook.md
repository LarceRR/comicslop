# Operations runbook

## Process health

- GET /api/v1/health/live checks process liveness only.
- GET /api/v1/health/ready checks PostgreSQL and Redis independently; HTTP 503 means the app is not ready.
- Check the process logs for background job failures. Logs must not include request query strings, cookies, access tokens or signed media URLs.

## Monitoring and alerts

Prometheus can scrape GET /api/v1/operations/metrics. Set METRICS_BEARER_TOKEN and store the same value in a Prometheus credentials file; without it, the endpoint falls back to owner-session authentication. A sample scrape job and alert rules are in docs/prometheus-alerts.yml. Alert on an unreachable scrape target, a sustained outbox age above two minutes, failed queue jobs, failed generation runs, unknown publication deliveries and social connections needing reauthorization. Unknown deliveries require owner review, not automatic retry.

## Generation failures

Inspect GET /api/v1/production/runs/:id and its stage history/diagnostics. Transient network, timeout, rate-limit and provider 5xx failures receive bounded automatic retries. Other failures remain failed until the owner corrects configuration or retries manually. Manual retry reuses the same generation run and quota reservation. QA-blocked runs do not become publishable without a passing QA result.

## Publication failures

Inspect GET /api/v1/publications/distributions/:id and the delivery records. Retry only a failed destination; never create a new generation to repair a delivery. needs_reauth means reconnect the provider. unknown means the request may have been accepted: inspect the provider account first. If it exists, POST /api/v1/publications/deliveries/:id/reconcile with outcome=published and the externalPostId. If you have verified it does not exist, reconcile with outcome=not_published and a note of at least 10 characters; only then will a new attempt be queued.

Do not manually retry an unknown delivery. The endpoint rejects this to avoid duplicate posts.

## Worker / queue recovery

PostgreSQL outbox records are authoritative. The runtime redispatches pending events, checks for missing/failed BullMQ jobs, requeues due retry records, recovers generation runs left running for more than 60 minutes and marks publication submissions left publishing for more than 10 minutes as unknown. Queue loss does not require regenerating a comic. A publication marked unknown must be reconciled before another publish call.

## Database backup and restore

Take regular PostgreSQL logical backups, for example:

```bash
pg_dump --format=custom --no-owner --file=comicslop.dump "$DATABASE_URL"
pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" comicslop.dump
```

Test restores into a separate database. Back up the object-storage bucket independently and preserve the TOKEN_ENCRYPTION_KEY securely. Restoring PostgreSQL without the matching encryption key makes stored social credentials unusable; restoring PostgreSQL without the corresponding media objects leaves assets missing.

## Retention and cleanup

Keep generation stage history and publication attempts long enough for debugging and audit. Remove expired owner sessions and consumed/expired OAuth states using a scheduled maintenance policy. Object storage cleanup must preserve media referenced by ready content and should be reconciled against DB records before deleting. Never delete media while a platform may still be fetching it.

## Live platform checklist

- Confirm the correct owner account and destination IDs.
- Confirm scopes and connection status.
- Confirm public HTTPS image fetch succeeds without cookies.
- Confirm image format, dimensions, aspect ratio and carousel count.
- Run one dedicated test post and inspect the resulting external permalink.
- Confirm provider rate limits and app mode/review requirements before enabling scheduled live publishing.
