# LedgerCore

A digital wallet and double-entry financial ledger backend built with TypeScript, Express, PostgreSQL, and Drizzle ORM. All monetary amounts are represented in integer minor units (cents) and backed by an immutable, balanced double-entry journal.

## Architecture

LedgerCore is organized as a modular monolith with feature-based modules under `src/modules/`:

```text
src/
├── config/                  # Environment validation, Pino logger, Prometheus metrics
├── db/                      # PostgreSQL client and Drizzle schema exports
└── modules/
    ├── auth/                # Better Auth integration, session & admin RBAC middleware
    ├── deposits/            # Deposit initiation, simulated/Stripe providers, webhook handler
    ├── docs/                # OpenAPI 3.1 spec generator (Zod-synced) & Scalar API docs
    ├── idempotency/         # Idempotency-Key hashing, atomic replay, conflict protection
    ├── ledger/              # Double-entry posting engine, reversals, trial-balance reconciliation
    ├── transfers/           # Atomic peer-to-peer wallet transfers
    ├── wallets/             # 1:1 USD wallet provisioning, balance & cursor-paginated history
    └── withdrawals/         # Withdrawal holds, admin settlement & failure release
```

## Tech Stack

- **Runtime & Framework**: Node.js, TypeScript, Express 5
- **Database & ORM**: PostgreSQL (Neon), Drizzle ORM
- **Validation & API Docs**: Zod, `@asteasolutions/zod-to-openapi`, Scalar (`@scalar/express-api-reference`)
- **Authentication**: Better Auth (cookie sessions & Bearer tokens, role-based admin access)
- **Payments & Secrets**: Stripe SDK (webhook HMAC verification), Infisical (runtime secret injection)
- **Observability**: Pino structured logging, Prometheus (`prom-client`) + Grafana via Docker Compose
- **Testing**: Vitest, Supertest

## Prerequisites

- Node.js 22+
- PostgreSQL database (e.g., Neon) with separate `DATABASE_URL` and `TEST_DATABASE_URL`
- [Infisical CLI](https://infisical.com/docs/cli/overview) for runtime secret injection
- Docker & Docker Compose (optional, for local Prometheus & Grafana)

## Environment Variables

Secrets are injected at runtime via Infisical (`infisical run --env=dev -- ...`) rather than `.env` files:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | No | `development` (default), `test`, or `production` |
| `PORT` | No | HTTP server port (default `3000`) |
| `LOG_LEVEL` | No | Pino log level (default `info`) |
| `DATABASE_URL` | Yes (non-test) | PostgreSQL connection string for dev/prod |
| `TEST_DATABASE_URL` | Yes (`test`) | Isolated PostgreSQL connection string for tests |
| `BETTER_AUTH_SECRET` | Yes | Signing secret (minimum 32 characters) |
| `BETTER_AUTH_URL` | No | Base URL for Better Auth (defaults to `http://localhost:<PORT>`) |
| `STRIPE_SECRET_KEY` | Yes | Stripe API secret key |
| `STRIPE_WEBHOOK_SECRET` | Yes | Stripe webhook endpoint signing secret |
| `METRICS_TOKEN` | No | Optional Bearer token protecting `GET /metrics` |

## Getting Started

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Run database migrations**

   ```bash
   npm run db:migrate
   ```

3. **Start the development server**

   ```bash
   npm run dev
   ```

4. **Typecheck & Run Tests**

   ```bash
   npm run typecheck
   npm test
   ```

## API Documentation

LedgerCore publishes a live OpenAPI 3.1 specification generated directly from its Zod validation schemas:

- **Interactive Docs (Scalar)**: `GET /api/v1/docs`
- **OpenAPI 3.1 JSON Spec**: `GET /api/v1/openapi.json`

### Quickstart Walkthrough

1. **Register two users** via `POST /api/auth/sign-up/email` (each sign-up auto-provisions a USD wallet).
2. **Sign in** via `POST /api/auth/sign-in/email` and call `GET /api/v1/wallet` to inspect `walletId` and `availableBalance`.
3. **Fund a wallet** via `POST /api/v1/deposits` (with an `Idempotency-Key` header) and settle via `stripe listen --forward-to localhost:3000/api/v1/webhooks/stripe`.
4. **Transfer or withdraw** via `POST /api/v1/transfers` (using the second user's `walletId` as `toWalletId`) or `POST /api/v1/withdrawals`.

### Key API Conventions

- **Authentication**: Authenticate via Better Auth (`/api/auth/sign-up/email`, `/api/auth/sign-in/email`) using either the `better-auth.session_token` HTTP-only cookie or `Authorization: Bearer <token>`.
- **Idempotency**: Mutating endpoints (`POST /api/v1/deposits`, `POST /api/v1/transfers`, `POST /api/v1/withdrawals`) require an `Idempotency-Key` header. Replaying the same key with the same payload returns the stored response; reusing a key with a different payload returns `422`; concurrent in-flight requests return `409`.
- **Pagination**: `GET /api/v1/wallet/transactions` uses opaque base64url keyset cursors (`limit`, `cursor`) and returns `{ items, nextCursor }`.
- **Monetary Units**: All amounts are positive integers in minor units (cents).

## Observability

- **Liveness**: `GET /api/v1/health`
- **Readiness**: `GET /api/v1/ready`
- **Prometheus Metrics**: `GET /metrics` (supports optional `METRICS_TOKEN` Bearer auth)

To run the local Prometheus and Grafana stack:

```bash
docker compose up -d
```

- **Prometheus**: `http://localhost:9090`
- **Grafana**: `http://localhost:3001`
