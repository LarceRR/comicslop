# Architecture

## Product boundary

comicslop is a private single-owner modular monolith. It does not contain author accounts, workspaces, memberships, invitations, public registration or tenant IDs. Owner login and social OAuth are separate.

## Runtime topology

```mermaid
flowchart TD
  OWNER[Owner browser] --> API[NestJS API]
  API --> AUTH[Owner access]
  API --> PROD[Production pipeline]
  API --> SOCIAL[Social connections]
  API --> MEDIA[Media service]
  PROD --> FICBOOK[Ficbook source adapter]
  FICBOOK --> FICBOOKNET[Ficbook.net]
  PROD --> PG[(PostgreSQL)]
  PROD --> OUTBOX[Durable outbox]
  OUTBOX --> REDIS[(Redis / BullMQ)]
  REDIS --> WORKER[Background worker]
  WORKER --> TEXT[Text provider: mock / Qwen]
  WORKER --> IMAGE[Image provider: mock / Qwen]
  WORKER --> QA[Story + visual QA]
  QA --> DIST[Distribution fan-out]
  DIST --> VK[VK adapter]
  DIST --> IG[Instagram adapter]
  MEDIA --> STORAGE[Local / S3-compatible R2]
  SOCIAL --> TOKENS[Encrypted credentials]
  TOKENS --> PG
```

## Modules

| Module        | Responsibility                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| Config        | Startup validation and optional provider settings                                                                   |
| Owner         | Password verification, hashed session tokens, HttpOnly cookie and revocation                                        |
| Social        | Owner-bound one-time OAuth state, encrypted tokens, scopes, expiry, disconnect and reauthorization                  |
| Production    | Generation runs, Ficbook source import, stage history, deterministic story QA, provider adapters and content assembly |
| Scheduler     | Owner timezone, active days, time window, daily quota and pause/resume                                              |
| Media         | Image signature/dimension validation, ordered assets, private retrieval, signed public URLs and local/R2 storage    |
| Publication   | Distribution fan-out, destination state machine, attempts, idempotency, retries and ambiguous-result reconciliation |
| Queue runtime | PostgreSQL outbox dispatch, BullMQ worker, stale-run recovery and queue-loss reconciliation                         |
| Health        | Liveness and PostgreSQL/Redis readiness                                                                             |

## Generation and publication sequence

```mermaid
sequenceDiagram
  participant O as Owner
  participant A as API
  participant D as PostgreSQL
  participant Q as BullMQ
  participant W as Worker
  participant P as Providers
  participant S as Social APIs
  O->>A: Create run + Idempotency-Key
  A->>D: Atomically reserve one quota unit and write outbox
  A-->>O: Run ID
  D->>Q: Outbox dispatcher enqueues stable job
  Q->>W: Generation job
  W->>P: Draft, critique, revise and generate images
  W->>D: Persist stages, story, assets and QA
  W->>D: Create one distribution and destination deliveries
  D->>Q: Outbox dispatcher enqueues each delivery
  Q->>W: Destination-specific publish jobs
  W->>S: Official provider API
  S-->>W: External post IDs / normalized errors
  W->>D: Persist attempts and delivery status
```

## Key invariants

- One accepted logical comic generation reserves exactly one quota unit. Retries and platform fan-out do not consume additional units.
- The default quota is four per owner-local calendar day; timezone is an IANA identifier.
- A ready comic creates one distribution and one delivery for each currently connected destination. Delivery outcomes are independent.
- PostgreSQL is the source of truth. Redis queue loss is reconciled from the outbox and durable run/delivery state.
- A provider publish timeout or worker interruption after submission is ambiguous. It becomes unknown and requires owner reconciliation; it is never blindly replayed.
- Social tokens are authenticated-encrypted at rest. Raw tokens and OAuth query values are excluded from request logs.
- Missing external credentials do not prevent mock-mode startup, migrations or deterministic CI.

## Ficbook source flow

Ficbook is an input adapter, separate from text-generation and image-generation providers. The owner searches with include/exclude-tag and size filters; the provider scans a bounded number of pages and rejects works with any excluded tag. A selected work ID is stored in `generation_runs.input`. The worker imports its chapters once, persists the bounded full text as a run checkpoint, and passes it to the idea stage. The AI stages derive a high-level plot summary and create an original comic adaptation. Source text is omitted from request logs and API run serialization.

The browser profile is stored outside the repository. The provider respects a minimum navigation interval and reports Cloudflare or age-confirmation challenges; it does not solve or bypass them.

## Dependency direction

Controllers translate HTTP requests. Application services own orchestration and state transitions. Ficbook is a source adapter; text and image model integrations remain generation providers. Provider HTTP/browser details remain in adapters. PostgreSQL owns durable state; BullMQ is only an execution mechanism. Do not add a user/workspace tenancy abstraction.

## Deployment assumptions

Run API and worker in a trusted private network. Configure HTTPS public media delivery for Instagram, a private database, Redis, persistent object storage, owner password hash and a 32-byte encryption key. See the runbook for backups, restore, retention and recovery.
