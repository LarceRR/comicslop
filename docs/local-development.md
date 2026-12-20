# Local development

## Prerequisites

- Node.js 24 LTS (22.12+ supported) and npm 10+.
- Docker Engine and Docker Compose plugin.
- PostgreSQL 17 and Redis 7 are started by Compose.

## First run

```bash
npm install
npx patchright install chromium
cp .env.example .env
docker compose up -d
npm run build
npm run db:migrate
npm run start:dev
```

Generate OWNER_PASSWORD_HASH using the command in .env.example and TOKEN_ENCRYPTION_KEY with openssl rand -base64 32. Keep both in a local secret store; never commit .env.

## Environment reference

| Variable                                                           | Default                          | Purpose                                                                                          |
| ------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------ |
| NODE_ENV                                                           | development                      | Runtime mode                                                                                     |
| HOST / PORT                                                        | 127.0.0.1 / 3000                 | Bind address and port; keep loopback for local development                                       |
| API_PREFIX                                                         | api/v1                           | API route prefix                                                                                 |
| DATABASE_URL                                                       | local Compose DSN                | PostgreSQL connection string                                                                     |
| DATABASE_POOL_MAX                                                  | 10                               | Maximum DB pool size                                                                             |
| REDIS_URL                                                          | redis://localhost:6379           | Redis/BullMQ connection                                                                          |
| CORS_ORIGINS                                                       | http://localhost:3001            | Comma-separated browser origins                                                                  |
| LOG_LEVEL                                                          | info                             | Pino log level                                                                                   |
| METRICS_BEARER_TOKEN                                               | unset                            | Optional dedicated bearer token for Prometheus scraping; if unset, the owner session is required |
| OWNER_PASSWORD_HASH                                                | unset                            | scrypt hash for the single owner password                                                        |
| OWNER_SESSION_TTL_HOURS                                            | 168                              | Owner session lifetime, 1–720 hours                                                              |
| TOKEN_ENCRYPTION_KEY                                               | unset                            | Base64-encoded 32-byte key for social tokens and signed local media URLs                         |
| OWNER_TIMEZONE                                                     | Europe/Amsterdam                 | Default IANA timezone before schedule settings are changed                                       |
| DAILY_GENERATION_QUOTA                                             | 4                                | Default daily logical comic generation quota                                                     |
| FICBOOK_ENABLED / FICBOOK_HEADLESS                                 | true / true                      | Enable source search and run Chromium in headless mode                                            |
| FICBOOK_PROFILE_DIR                                                 | ./var/ficbook-profile             | Persistent Chromium profile and Ficbook session data                                              |
| FICBOOK_MIN_REQUEST_INTERVAL_MS                                    | 3000                             | Minimum delay between Ficbook page navigations                                                    |
| FICBOOK_MAX_SEARCH_PAGES / FICBOOK_MAX_CHAPTERS                    | 10 / 40                           | Bounds for search traversal and imported chapters                                                 |
| FICBOOK_MAX_STORY_CHARS                                             | 120000                           | Maximum imported text size before the worker rejects the work                                     |
| GENERATION_SCHEDULER_ENABLED                                       | true                             | Enables automatic schedule ticks                                                                 |
| COMIC_DEFAULT_BRIEF                                                | built-in short comic brief       | Brief used by scheduled generation                                                               |
| TEXT_PROVIDER / IMAGE_PROVIDER                                     | mock                             | mock or qwen provider selection                                                                  |
| QWEN_API_KEY                                                       | unset                            | Optional Qwen API key                                                                            |
| QWEN_TEXT_BASE_URL / QWEN_TEXT_MODEL                               | unset / qwen-plus                | Qwen text endpoint and model                                                                     |
| QWEN_IMAGE_ENDPOINT / QWEN_IMAGE_TASKS_ENDPOINT / QWEN_IMAGE_MODEL | unset / derived / qwen-image-3.0 | Qwen image generation and task polling                                                           |
| VK_APP_ID / VK_APP_SECRET / VK_REDIRECT_URI / VK_GROUP_ID          | unset                            | Owner VK OAuth app and community destination                                                     |
| VK_API_VERSION                                                     | 5.199                            | VK API version                                                                                   |
| META_APP_ID / META_APP_SECRET / INSTAGRAM_REDIRECT_URI             | unset                            | Owner Instagram Login app configuration                                                          |
| META_GRAPH_API_VERSION                                             | v27.0                            | Instagram Graph API version                                                                      |
| SOCIAL_PROVIDER_MODE                                               | mock                             | mock or live publishing mode                                                                     |
| MEDIA_DRIVER                                                       | local                            | local or r2 object storage                                                                       |
| MEDIA_LOCAL_DIR                                                    | ./var/media                      | Local persistent media directory                                                                 |
| MEDIA_PUBLIC_BASE_URL                                              | unset                            | Public HTTPS origin for media delivery                                                           |
| R2_ENDPOINT / R2_BUCKET / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY  | unset                            | Cloudflare R2/S3-compatible storage credentials                                                  |
| R2_REGION                                                          | auto                             | S3 signing region                                                                                |

External provider credentials are optional at boot. Keep TEXT_PROVIDER, IMAGE_PROVIDER and SOCIAL_PROVIDER_MODE on mock for local tests. Live publishing requires owner OAuth, public HTTPS media delivery and platform-specific account permissions.

## Main endpoints

- POST /api/v1/owner/session — owner login; sets an HttpOnly cookie.
- GET /api/v1/owner/session and DELETE /api/v1/owner/session — session status and logout.
- GET /api/v1/connections — social connection status.
- POST /api/v1/connections/{vk|instagram}/oauth/start — begin owner OAuth.
- POST /api/v1/production/runs — accept a generation with Idempotency-Key.
- GET /api/v1/production/runs and GET /api/v1/production/runs/:id — generation status and stage diagnostics.
- GET/PATCH /api/v1/production/schedule — timezone, quota, active days, time window and pause state.
- GET /api/v1/publications/distributions — distribution status and per-platform deliveries.
- POST /api/v1/publications/deliveries/:id/retry — retry one failed destination.
- POST /api/v1/publications/deliveries/:id/reconcile — resolve an ambiguous publish result after checking the platform.
- GET /api/v1/operations/metrics — authenticated Prometheus exposition.
- GET /api/v1/health/live and GET /api/v1/health/ready — liveness and readiness.

All control-plane endpoints require the owner session, except health probes and signed public media URLs. The metrics endpoint also requires owner authentication.

## Migrations

SQL migrations live in src/infrastructure/database/migrations. The runner creates schema_migrations, acquires a PostgreSQL advisory lock, applies each migration transactionally and records its ID. Never edit a migration already applied in a shared environment; add a new migration.

## Tests and checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run db:migrate
npm run test:integration
```

Integration tests require PostgreSQL and Redis services from Compose. They run migrations, verify the single-owner schema, test atomic quota reservation and execute a full mock generation-to-cross-post workflow. They do not call VK, Meta or Qwen.

Prettier is available with npm run format and npm run format:check, but formatting is optional and is intentionally not a CI gate.

## Storage and local media

Media is normalized to JPEG during ingestion, EXIF orientation is applied and metadata is stripped. Local storage is appropriate for development only; keep ./var/media persistent. Instagram fetches signed/public media over HTTPS, so local-only URLs cannot be used for live publishing unless the service is exposed through a controlled HTTPS origin.

## Security

Do not expose the container/API port publicly without TLS, restrictive CORS, owner authentication and a private network boundary. Never commit tokens, owner password hashes, encryption keys or signed URLs. The API and worker should run with least-privilege database, Redis and object-storage credentials.


## Ficbook story source

The production page has a source switch between a manual brief and Ficbook. Search supports required tags (all must match), excluded tags (any match rejects the work) and size categories. Search continues across result pages until it finds the requested number of accepted works or reaches `FICBOOK_MAX_SEARCH_PAGES`.

After a work is selected, the generation run stores its Ficbook ID. The worker imports the available chapters before idea generation and persists the text checkpoint in the run's JSONB input. The import is bounded by `FICBOOK_MAX_CHAPTERS` and `FICBOOK_MAX_STORY_CHARS`; it fails rather than silently truncating a work. The original source text is not returned by the runs API or repeated in model-request logs.

Chromium is installed by the Dockerfile. For local development, run `npx patchright install chromium` after installing npm dependencies. Keep `FICBOOK_PROFILE_DIR` on a persistent local volume if the Ficbook session must survive restarts. The profile contains browser session data and must never be committed. Cloudflare challenges and 18+ confirmations are not automated; the provider stops and reports them.
