# Code Walkthrough Cheat Sheet (For the 45-Minute Live Session)

Every file in this repo, what it does in one sentence, and the likely deep-dive or curveball question for it.

## App Routes (`app/`)

| File | What It Does | Likely Question & Short Answer |
|---|---|---|
| `app/layout.tsx` | Root HTML shell, loads Geist fonts and `globals.css`. | Standard Next.js App Router root layout. |
| `app/page.tsx` | Dynamic Server Component (`force-dynamic`) that reads the signed session cookie and safe runtime labels (`VERCEL_REGION`, DB hostname, credential strategy) and passes them into `<Chat />`. | *"Why `force-dynamic`?"* So each request reads the user's current session cookie and runtime env cleanly without risking stale build-time values. |
| `app/chat.tsx` | Single Client Component (`"use client"`) for the chat UI: persona switcher, runtime/boundary bar, AI Gateway model/failover selector, canned prompts, tool provenance box, and per-turn telemetry bar. | *"Why `"use client"`?"* Uses React state and `useChat` from `@ai-sdk/react` for streaming UI interaction; database credentials and secrets never touch this file. |
| `app/api/chat/route.ts` | POST endpoint on Vercel Fluid Compute (Node runtime). Reads signed cookie email, resolves primary/fallback model, streams `ToolLoopAgent`, and attaches model/latency/token/cost metadata. | *"Why Node runtime instead of Edge?"* Needs TCP Postgres (`pg`) and Secure Compute VPC peering, both of which run on Node. |
| `app/api/session/route.ts` | GET/POST endpoint that reads or sets the HMAC-signed HTTP-only demo persona cookie (`Guest`, `Dana`, `Sam`). | *"How would auth work in prod?"* Delete this route and validate the retailer's existing storefront session cookie/JWT behind CloudFront. |

## Core Logic (`lib/`)

| File | What It Does | Likely Question & Short Answer |
|---|---|---|
| `lib/agent.ts` | Configures `ToolLoopAgent`, system instructions, model allowlist, and `providerOptions.gateway` (`models` failover chain, usage `tags`, optional `zeroDataRetention`). | *"How do you swap models or add failover?"* Change `ASSISTANT_MODEL` / `FALLBACK_MODEL` env vars or pass a model list in `providerOptions.gateway.models`. Zero provider SDK imports. |
| `lib/session.ts` | HMAC-SHA256 cookie signing/verification for the two demo customers. | Keeps identity server-side so prompt injection cannot impersonate another customer. |
| `lib/credentials.ts` | Credential abstraction (`env` active in demo; `vault-oidc` and `aws-rds-iam` documented stubs) plus safe hostname parser for the UI bar. | *"Why Vault vs RDS IAM?"* Use RDS IAM for AWS-only shops without Vault; use Vault here because it is already their standard and also covers VPC-only APIs. |
| `lib/db/client.ts` | Lazily creates a `pg.Pool` (`max: 2`), registers it with `attachDatabasePool(pool)` for Fluid Compute, and renews the pool before a dynamic lease expires. | *"Why `attachDatabasePool` and `max: 2`?"* Fluid Compute suspends idle instances; `attachDatabasePool` drains connections cleanly so we do not exhaust the customer's RDS connection limit. |
| `lib/retail/queries.ts` | All 6 parameterized `SELECT` queries (`listStores`, `findProducts`, `checkAvailability`, `getPrice`, `getOrder`, `listOrdersForEmail`) plus `money()` cents formatter. | Strictly read-only SQL in one auditable file. `getOrder` enforces `where o.id = $1 and lower(o.email) = lower($2)`. |
| `lib/retail/tools.ts` | Wraps the 6 queries as Zod-validated AI SDK tools. `getOrder` and `listMyOrders` close over `customerEmail` from the server cookie. | *"What stops prompt injection from reading someone else's order?"* `getOrder` only takes `orderId` in its schema; email is closed over from the server session cookie. |

## Scripts & Tests

| File | What It Does |
|---|---|
| `lib/db/schema.sql` & `seed.sql` | 7 retail tables (`stores`, `products`, `variants`, `inventory`, `prices`, `orders`, `order_items`) and demo data. |
| `scripts/db-local.mts` | Runs in-memory PGlite over TCP on port 5432 for local dev with zero Docker setup. |
| `scripts/db-setup.mts` | Applies `schema.sql` and `seed.sql` to any external Postgres (`RETAILER_DATABASE_URL`). |
| `tests/tools.test.mts` | 11 fast in-process PGlite tests verifying pricing rules, stock math, read-only tools, order isolation, and cookie signing. |

## Quick Live Curveball Playbook

- **"Security says no data can leave `us-east-1`."**
  1. RDS stays in `us-east-1`.
  2. Pin Vercel Function region to `iad1` (`us-east-1`) in `vercel.json` or Project Settings + Secure Compute in `us-east-1`.
  3. Enable `GATEWAY_ZDR="true"` (`zeroDataRetention: true`) and region-compliant model endpoints (e.g., AWS Bedrock in `us-east-1` behind AI Gateway).
- **"Our budget just got cut in half. What goes first?"**
  Keep the Phase 1 security boundary (read-only DB, OIDC, AI Gateway) and defer Phase 2 (storefront migration, Rolling Releases, refund Workflows). Use AI Gateway to route simple FAQ/stock queries to cheaper/faster models (`gpt-oss-120b` / `gemini-2.5-flash`) instead of frontier models on every turn.
- **"Add a new fallback model or change the model live."**
  Edit `MODEL_OPTIONS` / `DEFAULT_FALLBACK` in `lib/agent.ts` (or update `ASSISTANT_MODEL` / `FALLBACK_MODEL` env vars in Vercel and redeploy) with zero provider SDK changes.
- **"What would you do differently in production?"**
  1. Replace `lib/session.ts` with the storefront's real auth cookie/JWT.
  2. Wire `fromVaultViaOidc()` (or `aws-rds-iam`) over Secure Compute VPC peering.
  3. Add an automated LLM eval suite (the current 11 tests verify deterministic tools, not model adherence).
  4. Turn on `GATEWAY_ZDR="true"` with a frontier model.
