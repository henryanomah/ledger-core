![LedgerCore — Digital Wallet & Double-Entry Ledger](docs/img/hero.jpg)

# LedgerCore

A digital wallet and double-entry financial ledger backend built with **TypeScript**, **Express 5**, **PostgreSQL**, and **Drizzle ORM**.

**[Live Interactive API Docs (Scalar)](https://ledger-core-bcep.onrender.com/api/v1/docs)** · **[OpenAPI 3.1 Spec](https://ledger-core-bcep.onrender.com/api/v1/openapi.json)** · **[Health Check](https://ledger-core-bcep.onrender.com/api/v1/health)**

![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539?style=flat-square&logo=openapiinitiative&logoColor=white)

## Why LedgerCore

- **Strict Double-Entry Accounting**: Every deposit, transfer, withdrawal, and reversal posts an immutable, balanced journal transaction (`totalDebits === totalCredits`) in integer minor units (cents)—never floating-point math.
- **Deadlock-Free Concurrency**: Multi-account postings lock ledger accounts in deterministic ascending UUID order (`SELECT ... FOR UPDATE`), eliminating deadlocks on opposing concurrent transfers (`A → B` and `B → A`).
- **Atomic Idempotency**: Mutating endpoints (`POST /api/v1/deposits`, `/transfers`, `/withdrawals`) enforce `Idempotency-Key` with SHA-256 payload hashing—replaying identical retries (`201`), rejecting payload mismatches (`422`), and guarding concurrent in-flight requests (`409`).
- **Compensating Reversals & Reconciliation**: Historical rows are never mutated or deleted; reversals post equal-and-opposite entries, and `GET /api/v1/admin/reconciliation` verifies global trial-balance integrity.
- **Signed Webhook Deduplication**: Stripe webhooks verify HMAC-SHA256 `stripe-signature` headers over raw request bytes and deduplicate replayed events atomically.

## Double-Entry Money Flow

![Double-Entry Money Flow](docs/img/money-flow.jpg)

LedgerCore is organized as a modular monolith under `src/modules/`:

| Module        | Responsibility                                                                      |
| :------------ | :---------------------------------------------------------------------------------- |
| `auth`        | Better Auth integration, cookie & Bearer sessions, admin RBAC middleware            |
| `wallets`     | 1:1 USD wallet provisioning, available balance, cursor-paginated ledger history     |
| `deposits`    | Deposit initiation, Stripe/simulated providers, HMAC-verified webhook handler       |
| `transfers`   | Atomic peer-to-peer transfers between wallets                                       |
| `withdrawals` | Withdrawal holds, admin settlement, and failure release                             |
| `ledger`      | Double-entry posting engine, reversals, and trial-balance reconciliation            |
| `idempotency` | `Idempotency-Key` hashing, atomic replay, and conflict protection                   |
| `docs`        | Zod-synced OpenAPI 3.1 spec (`/api/v1/openapi.json`) and Scalar UI (`/api/v1/docs`) |

## Concurrency & Load Verification

![Concurrency & Double-Spend Protection](docs/img/concurrency-guard.jpg)

`npm run verify:concurrency` ([`scripts/load-concurrency.ts`](scripts/load-concurrency.ts)) fires **30 simultaneous HTTP requests** against a shared hot wallet (15 parallel transfers, 10 parallel withdrawals, and 5 opposing transfers) and asserts zero deadlocks, zero negative balances, and passing global reconciliation:

| Metric                               | Observed Result                                                         |
| :----------------------------------- | :---------------------------------------------------------------------- |
| Concurrent HTTP Requests             | `30` (`15` transfers, `10` withdrawals, `5` opposing transfers)         |
| Succeeded (`201 Created`)            | `16`                                                                    |
| Rejected Insufficient Funds (`422`)  | `14`                                                                    |
| Server Errors / Deadlocks (`5xx`)    | `0`                                                                     |
| Elapsed Time                         | `5648 ms`                                                               |
| Global Reconciliation (`isBalanced`) | `true` (`totalDebits: 28500`, `totalCredits: 28500`, `0` discrepancies) |

## Getting Started

### Prerequisites

- **Node.js 22+** and **PostgreSQL** (e.g., Neon with separate `DATABASE_URL` and `TEST_DATABASE_URL`)
- **[Infisical CLI](https://infisical.com/docs/cli/overview)** for runtime secret injection (no `.env` files)
- **Docker & Docker Compose** (optional, for production image or local Prometheus & Grafana)

### Quick Commands

```bash
npm install               # Install dependencies
npm run db:migrate        # Run Drizzle migrations
npm run dev               # Start dev server with Infisical
npm run typecheck         # Run TypeScript typecheck
npm run build             # Compile production JS to dist/
npm test                  # Run full Vitest unit & integration suite
npm run verify:concurrency # Run hot-wallet concurrency verification
```

<details>
<summary><strong>Environment Variables</strong> (injected at runtime via Infisical)</summary>

| Variable                | Required       | Description                                                      |
| :---------------------- | :------------- | :--------------------------------------------------------------- |
| `NODE_ENV`              | No             | `development` (default), `test`, or `production`                 |
| `PORT`                  | No             | HTTP server port (default `3000`)                                |
| `LOG_LEVEL`             | No             | Pino log level (default `info`)                                  |
| `DATABASE_URL`          | Yes (non-test) | PostgreSQL connection string for dev/prod                        |
| `TEST_DATABASE_URL`     | Yes (`test`)   | Isolated PostgreSQL connection string for tests                  |
| `BETTER_AUTH_SECRET`    | Yes            | Signing secret (minimum 32 characters)                           |
| `BETTER_AUTH_URL`       | No             | Base URL for Better Auth (defaults to `http://localhost:<PORT>`) |
| `STRIPE_SECRET_KEY`     | Yes            | Stripe API secret key                                            |
| `STRIPE_WEBHOOK_SECRET` | Yes            | Stripe webhook endpoint signing secret                           |
| `METRICS_TOKEN`         | No             | Optional Bearer token protecting `GET /metrics`                  |

</details>

## API Documentation

LedgerCore publishes an OpenAPI 3.1 specification generated directly from its Zod schemas:

- **Interactive Docs (Scalar)**: `GET /api/v1/docs`
- **OpenAPI 3.1 JSON Spec**: `GET /api/v1/openapi.json`

<details>
<summary><strong>Quickstart Walkthrough</strong></summary>

1. **Register two users** via `POST /api/auth/sign-up/email` (each sign-up auto-provisions a USD wallet).
2. **Sign in** via `POST /api/auth/sign-in/email` and call `GET /api/v1/wallet` to inspect `walletId` and `availableBalance`.
3. **Fund a wallet** via `POST /api/v1/deposits` (with an `Idempotency-Key` header) and settle via `stripe listen --forward-to localhost:3000/api/v1/webhooks/stripe`.
4. **Transfer or withdraw** via `POST /api/v1/transfers` (using the second user's `walletId` as `toWalletId`) or `POST /api/v1/withdrawals`.

</details>

## Production, CI/CD & Observability

![Grafana Node.js CPU, Event Loop, and Version](docs/img/grafana-runtime-1.png)
![Grafana Node.js Memory Usage and Active Handlers](docs/img/grafana-runtime-2.png)
![Grafana Node.js Heap Detail](docs/img/grafana-runtime-3.png)

- **GitHub Actions CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): Runs `npm run typecheck`, `npm run build`, and `npx vitest run` on every push and pull request to `main`.
- **Docker Production Build** ([`Dockerfile`](Dockerfile)): Multi-stage Node 22 Alpine image compiling TypeScript to `dist/` with zero `.env` files.
- **Health & Metrics**: `GET /api/v1/health`, `GET /api/v1/ready`, and `GET /metrics` (Prometheus).
- **Local Monitoring Stack**: Run `docker compose up -d` for Prometheus (`http://localhost:9090`) and Grafana (`http://localhost:3001`).
