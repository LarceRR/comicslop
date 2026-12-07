# Architecture

## Product boundary

comicslop is a private application operated by one owner.

There is deliberately no multi-tenant ownership model: no author accounts, workspaces, memberships, invitations, public registration or tenant IDs. The owner's application login and social-provider OAuth are separate concerns. Private owner authentication and social connections are implemented in a later slice.

## Architectural style

Start with a modular monolith. Keep provider-specific HTTP calls and SDK types inside infrastructure adapters. Domain and application services must depend on contracts, not on VK, Meta, Qwen, Redis or storage SDKs.

\`\`\`mermaid
flowchart TD
API[HTTP API] --> APP[Application modules]
APP --> DOMAIN[Domain rules and contracts]
APP --> PORTS[Ports / interfaces]
PORTS --> DB[PostgreSQL adapters]
PORTS --> QUEUE[BullMQ infrastructure]
PORTS --> PROVIDERS[External provider adapters]
QUEUE --> REDIS[(Redis)]
DB --> POSTGRES[(PostgreSQL)]
PROVIDERS --> VK[VK API]
PROVIDERS --> META[Instagram API]
PROVIDERS --> GEN[Text / image providers]
PROVIDERS --> STORAGE[S3-compatible storage]
\`\`\`

## Current modules

| Module   | Responsibility                                                           |
| -------- | ------------------------------------------------------------------------ |
| Config   | Validate required runtime settings once at startup                       |
| Health   | Separate liveness from PostgreSQL/Redis readiness                        |
| Database | Own the PostgreSQL pool and SQL migration runner                         |
| Redis    | Own the shared Redis connection                                          |
| Queue    | Provide a BullMQ queue with no automatic retries by default              |
| Logging  | Emit structured Pino logs and remove query strings from request log URLs |

## Dependency rules

1. Controllers translate HTTP into application calls; they do not contain business rules.
2. Application services orchestrate domain behavior and depend on interfaces.
3. Domain code must not import NestJS, the PostgreSQL driver, BullMQ, Redis clients or provider SDKs.
4. Infrastructure modules implement adapters and expose narrow providers.
5. External credentials are read from runtime environment/secret storage only. They are never committed or returned by API endpoints.
6. PostgreSQL is the durable source of truth. Redis/BullMQ is execution infrastructure, not the only record of a generation or publication.
7. Queue jobs use one attempt unless a specific handler opts into retries after defining its idempotency and ambiguous-outcome behavior.

## Runtime and operations

- The liveness route reports whether the process can answer requests.
- The readiness route checks PostgreSQL and Redis independently and bounds each probe duration.
- SQL migrations are ordered, tracked in schema_migrations, serialized with a PostgreSQL advisory lock and applied transactionally.
- Request logs do not include query strings; authorization, cookie and API-key headers are redacted.
- Optional provider credentials are not part of this foundation's startup requirements. Missing provider configuration must be represented as an unavailable integration by the module that owns it, not by crashing unrelated modules.

## Persistence boundary

The first migration adds a small system_settings table for persistent owner-level settings. It does not introduce user, workspace or social-connection tables. Product data models are added with the relevant feature issues after their contracts are agreed.
