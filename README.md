# comicslop

Private, single-owner comic production and cross-platform publishing backend.

## Product boundary

One owner operates the control panel and connects one Instagram professional account and one VK community destination. There is no public registration, author onboarding, workspace or multi-tenant model.

## Implemented modules

- Owner password login and revocable HttpOnly session cookie.
- OAuth state bound to the owner session and provider; encrypted social credentials and connection lifecycle.
- Provider-based comic generation pipeline with free OpenRouter text models by default, optional Replicate text models, and Kling Image 4.0 panel generation.
- Structured story schema, deterministic continuity/consent checks, critique/revision stage and visual completeness gate.
- PostgreSQL-backed daily quota (default four, owner IANA timezone), scheduling settings and pause/resume.
- Durable DB outbox + BullMQ workers, bounded retry handling and worker recovery.
- Ordered media assets with local/R2 storage abstraction, signed public media URLs and validation.
- Platform-neutral distribution and per-destination delivery/attempt state.
- VK photo upload + wall publishing adapter and Instagram Login carousel publishing adapter.
- Health/readiness endpoints, authenticated Prometheus metrics, structured logs, SQL migrations and integration tests.

## Important external prerequisites

Code readiness does not mean provider accounts are already authorized. Set `OPENROUTER_API_KEY` for the default text provider, or select Replicate text generation and configure `REPLICATE_API_TOKEN`; Kling image generation uses Replicate in either case. VK, Meta and R2 credentials are configured separately. Social publishing can remain in mock mode until the owner's own approved/authorized accounts, correct permissions, a reachable HTTPS media origin and a verified platform setup are ready. See docs/owner-setup.md for exact configuration and known limitations.

VK photo-wall upload uses a user access token with the required permissions and community admin rights; the destination is still the configured community and posts are published with from_group=1. A community token alone is not sufficient for the photo upload sequence.

Instagram publishing requires a professional Business or Creator account and the Instagram Login permissions instagram_business_basic and instagram_business_content_publish. Instagram's image publishing requirements are stricter than the generic media store; use JPEG assets and public HTTPS URLs. The adapter rejects unsupported media before publication.

## Local setup

Requirements: Node.js 24 LTS (22.12+ accepted), npm 10+, Docker Engine and Docker Compose.

1. Install dependencies with npm install.
2. Copy .env.example to .env and generate OWNER_PASSWORD_HASH and TOKEN_ENCRYPTION_KEY.
3. Start PostgreSQL and Redis using docker compose up -d.
4. Build and migrate using npm run build and npm run db:migrate.
5. Start with npm run start:dev.

The API binds to 127.0.0.1 by default. Do not expose it publicly without HTTPS, owner credentials, restrictive CORS and deployment-level protections.

## First use

- Login: POST /api/v1/owner/session with the owner password; the API sets an HttpOnly session cookie.
- Start OAuth: POST /api/v1/connections/{vk|instagram}/oauth/start.
- Create a generation: POST /api/v1/production/runs with an Idempotency-Key header and a brief of 10–5000 characters.
- Inspect runs: GET /api/v1/production/runs and GET /api/v1/production/runs/:id.
- Manage schedule: GET/PATCH /api/v1/production/schedule.
- Inspect distributions and retry/reconcile individual deliveries under /api/v1/publications.

All control-plane endpoints except health and signed public media require the owner session.

## Ficbook browser API

This optional local tool uses Playwright-controlled Chromium to read Ficbook's rendered public pages. It does not call Ficbook's internal API and returns work metadata and links, not chapter text.

1. Install project dependencies with `npm install`.
2. Install Chromium with `npx playwright install chromium`.
3. Start the API with `npm run ficbook:api`.
4. Open `http://127.0.0.1:8787/` for the endpoint list.

Endpoints include `GET /api/v1/search?q=Гарри%20Поттер`, `GET /api/v1/random`, `GET /api/v1/random?q=Гарри%20Поттер`, and `GET /api/v1/fics/{fic-id}`. Search accepts `page` and `limit` parameters; query-based random chooses from the first search page. The server binds to localhost and runs Chromium headlessly by default; set `FICBOOK_API_PORT` to change the port or `FICBOOK_HEADLESS=false` to show Chromium for debugging. If Ficbook blocks automated access, the API reports an error instead of bypassing its checks.

## Quality commands

- npm run lint
- npm run typecheck
- npm test
- npm run build
- npm run db:migrate
- npm run test:integration (requires PostgreSQL with migrations applied)
- npm run format:check (optional local check; not a CI gate)

## Documentation

- docs/architecture.md
- docs/local-development.md
- docs/owner-setup.md
- docs/operations-runbook.md

## Scope and live acceptance

The automated CI suite uses deterministic test-only generation fixtures, local infrastructure and mocked HTTP; it does not call OpenRouter, Replicate or real social platform APIs. Real VK and Instagram test posts require the owner's credentials and dedicated test destinations and must be performed manually after setup. Never commit tokens, passwords, API keys or signed URLs.
