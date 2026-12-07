# comicslop

Private, single-owner system for producing comics and publishing them to the owner's social accounts.

The project is intentionally a **single-owner application**, not a multi-tenant SaaS. It does not contain author registration, workspaces, memberships, invitations, or third-party account onboarding.

## Current implementation

This repository is being built in vertical slices. The first foundation slice provides:

- NestJS 12 + TypeScript modular monolith.
- Validated environment configuration.
- PostgreSQL connection pool and versioned SQL migrations.
- Redis + BullMQ queue infrastructure.
- Structured JSON logging with request metadata and secret redaction.
- Liveness and dependency-readiness endpoints.
- Docker Compose for local PostgreSQL and Redis.
- Lint, formatting, typecheck, unit-test, integration-test, build and CI commands.

Generation, media storage, owner authentication and the VK/Instagram adapters are tracked in separate issues and are not represented as implemented yet.

## Requirements

- Node.js 24 LTS (Node.js 22.12+ is accepted by the project toolchain).
- npm 10+.
- Docker Engine + Docker Compose plugin.

## Local setup

1. Install dependencies:

   \`npm install\`

2. Create the local environment file:

   \`cp .env.example .env\`

3. Start infrastructure:

   \`docker compose up -d\`

4. Build the application and apply database migrations:

   \`npm run build\`

   \`npm run db:migrate\`

5. Start the API:

   \`npm run start:dev\`

The API binds to \`127.0.0.1\` by default. Change \`HOST\` only when the deployment network is private and access is otherwise protected. **Owner authentication is a follow-up issue; do not expose this foundation API directly to the public internet.**

## Health endpoints

- \`GET /api/v1/health/live\` — process liveness; does not depend on external services.
- \`GET /api/v1/health/ready\` — verifies PostgreSQL and Redis; returns HTTP 503 when either dependency is unavailable.

## Quality commands

- \`npm run lint\`
- \`npm run format:check\`
- \`npm run typecheck\`
- \`npm test\`
- \`npm run test:integration\` (requires PostgreSQL and applied migrations)
- \`npm run build\`

## Documentation

See [docs/architecture.md](docs/architecture.md) and [docs/local-development.md](docs/local-development.md) for module boundaries, dependency direction, configuration and operational notes.
