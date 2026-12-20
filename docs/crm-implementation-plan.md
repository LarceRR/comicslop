# CRM implementation plan

## Reused modules

- Existing owner session guard and encrypted social connections remain the authorization boundary.
- `generation_runs`, `generation_stage_runs`, `content_items`, `media_assets`, `distributions`, `publication_deliveries`, `publication_attempts`, `job_outbox`, `audit_events`, BullMQ, Redis and R2 are reused instead of duplicated.
- Existing generation and publication workers remain responsible for execution.

## Added control-plane modules

- `crm`: dashboard summaries, content CRUD/history/duplication, prompt templates and versions, analytics, notifications, activity and SSE-style event stream.
- Publication API additions: server-backed schedule changes and publish-now actions on individual deliveries.
- One migration adds prompt/version/execution, content history, notification and CRM settings tables.

## Frontend

- `apps/web` is a separate Vite React application using React Router, TanStack Query, Zustand and a typed API client.
- The backend continues to own all security and state; the browser uses HttpOnly owner-session cookies.

## Delivery order

1. Add migrations and CRM API.
2. Add schedule/publish-now endpoints.
3. Scaffold and implement the responsive control room.
4. Connect real queries and SSE/polling fallback.
5. Run migrations, builds, unit tests and integration checks.
