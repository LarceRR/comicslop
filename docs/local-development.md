# Local development

## Prerequisites

Use Node.js 24 LTS (22.12 or newer is supported), npm 10+, and Docker Compose.

## First run

\`\`\`bash
npm install
cp .env.example .env
docker compose up -d
npm run build
npm run db:migrate
npm run start:dev
\`\`\`

The PostgreSQL and Redis ports are published on loopback only. Data is persisted in named Docker volumes.

## Environment variables

| Variable          | Required | Default                | Description                                                        |
| ----------------- | -------- | ---------------------- | ------------------------------------------------------------------ |
| NODE_ENV          | No       | development            | Runtime environment                                                |
| HOST              | No       | 127.0.0.1              | HTTP bind address; keep loopback until owner authentication exists |
| PORT              | No       | 3000                   | HTTP port                                                          |
| API_PREFIX        | No       | api/v1                 | Global API prefix                                                  |
| DATABASE_URL      | Yes      | —                      | PostgreSQL connection URL                                          |
| DATABASE_POOL_MAX | No       | 10                     | Maximum PostgreSQL pool size                                       |
| REDIS_URL         | No       | redis://localhost:6379 | Redis connection URL                                               |
| CORS_ORIGINS      | No       | http://localhost:3001  | Comma-separated allowed browser origins                            |
| LOG_LEVEL         | No       | info                   | Pino log level                                                     |

Do not put real platform tokens, passwords or API keys in .env.example, source files, fixtures or logs.

## Database migrations

Migrations live in src/infrastructure/database/migrations and are named with an ordered numeric prefix, for example 0001_create_system_settings.sql.

For a development checkout:

\`\`\`bash
npm run build
npm run db:migrate
\`\`\`

The runner:

- creates schema_migrations if it does not exist;
- acquires a PostgreSQL advisory lock to prevent concurrent migration runs;
- applies each pending SQL file in its own transaction;
- records successful migrations and stops on the first failure.

Never edit a migration that has already been applied in a shared environment. Add a new migration instead.

## Tests and checks

Unit tests do not require external services:

\`\`\`bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
\`\`\`

Integration tests require a running PostgreSQL instance and the current migrations:

\`\`\`bash
npm run test:integration
\`\`\`

Tests use mocks/fakes and do not require VK, Meta, image-generation or LLM credentials.

## Health checks

- GET /api/v1/health/live is the liveness probe.
- GET /api/v1/health/ready is the readiness probe and returns 503 if PostgreSQL or Redis cannot respond.

## Container deployment

The Docker image binds the API to 0.0.0.0 so it can be reached inside the container network. Keep the container on a trusted private network and do not publish its API port publicly until the owner authentication issue is implemented.

## Security note

The private owner authentication flow is tracked separately. Until it is implemented, keep local development bound to loopback or run the container inside a trusted private network; do not publish its port to the public internet.
