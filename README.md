# Ridgeline Outfitters Support Assistant

A small AI shopping-support demo for a regional retailer whose data stays on AWS. Built as a Vercel Solutions Architect take-home.

**Live demo:** https://retail-support-assistant.vercel.app

## The scenario

Ridgeline Outfitters is a composite mid-market retailer (~$400M revenue, ~180 stores, ~40,000 SKUs with regional pricing). Their storefront runs on Next.js on EKS behind CloudFront, releases go through a two-week Jenkins train, pricing/inventory/orders live in RDS Postgres inside a private VPC, and secrets are managed in HashiCorp Vault.

Their Q4 support volume triples, so they want an AI assistant for stock, pricing, and order questions. Two internal prototypes already failed security review over two hard rules:
1. Pricing, inventory, and order data stays inside their AWS VPC. No database replica or customer data sync.
2. No static LLM provider API keys or database passwords in environment variables.

## Architecture (Augment and Connect)

EKS, RDS, CloudFront, Vault, and their VPC-only APIs stay on AWS. Vercel runs a stateless, read-only assistant behind CloudFront and reaches back into AWS only for the rows a question needs.

```mermaid
flowchart LR
  User["Browser"] --> CF["CloudFront"]
  CF --> EKS["Storefront (EKS)"]
  CF --> Vercel["Vercel (Next.js + Fluid Compute)"]

  subgraph VercelSide["Vercel (Stateless, Zero Data at Rest)"]
    Vercel --> SDK["AI SDK (ToolLoopAgent)"]
    SDK --> GW["AI Gateway (OIDC + Failover)"]
  end

  GW --> LLM["Model Providers"]

  subgraph AWS["Customer AWS VPC (Stays on AWS)"]
    Vault["HashiCorp Vault"]
    RDS[("RDS Postgres (Read-Only)")]
  end

  Vercel -. "OIDC -> Short-Lived DB Lease (Secure Compute)" .-> Vault
  Vercel == "Parameterized SELECTs (Secure Compute)" ==> RDS
```

**Why Vault OIDC here (and when I would use RDS IAM instead):**
Vercel supports native AWS OIDC federation (`@vercel/oidc-aws-credentials-provider` + `@aws-sdk/rds-signer`) for short-lived RDS tokens. For a customer without Vault, I would use RDS IAM auth to avoid adding another moving part. Ridgeline already runs Vault for every workload and also needs access to VPC-only APIs, so authenticating Vercel's OIDC token to Vault keeps them on one credential model.

In this public demo there is no live customer VPC or Vault cluster, so `CREDENTIAL_STRATEGY` runs as `env` against an external Supabase Postgres in `us-east-2` (outside Vercel). The credential seam lives in [lib/credentials.ts](lib/credentials.ts).

## Vercel primitives used

- **AI Gateway:** One endpoint authenticated with Vercel's OIDC token (no provider API keys), live model switching, automatic provider failover (`providerOptions.gateway.models`), usage tagging, and optional Zero Data Retention (`GATEWAY_ZDR="true"`). Trade-off: adds a gateway hop in front of model providers.
- **AI SDK (`ToolLoopAgent`):** Runs a bounded loop (`stepCountIs(8)`) over 6 read-only, Zod-typed SQL tools in [lib/retail/tools.ts](lib/retail/tools.ts) and streams tool provenance alongside each answer. Trade-off: step count must be capped to control token spend.
- **Fluid Compute:** Active CPU billing so the customer does not pay wall-clock compute while waiting on LLM streaming I/O, paired with `attachDatabasePool` in [lib/db/client.ts](lib/db/client.ts) so Postgres connections drain cleanly. Trade-off: small per-instance pool (`max: 2`) to protect RDS connection limits.
- **Secure Compute + OIDC:** Named production network path (static egress IPs + AWS VPC peering) into RDS and Vault. Trade-off: Enterprise plan requirement and upfront VPC coordination with their network team.

*(Phase 2: Preview Deployments, Rolling Releases, and Instant Rollback to move off the two-week Jenkins release train.)*

## Trying the demo

No login is required for stock or price questions. Click **Dana Reyes** or **Sam Okafor** in the header to test server-side session scoping (backed by a signed HTTP-only cookie).

1. **Stock + regional price (Guest):** *"Do you have the Ridgeline trail runners in a 10 wide? I'm near Austin."*
2. **Regional promo (Guest):** *"How much is the Stormline rain shell in Austin vs Denver?"* ($279.00 south promo vs $319.00 mountain list).
3. **Historical order vs today's price (Dana Reyes):** *"Why was I charged more for the rain shell than it says now?"* ($319.00 paid vs $279.00 today).
4. **Order isolation + Gateway failover (Dana Reyes):** Ask *"What is the status of order SO-551030?"* (Sam's order; returns the same not-found result as a fake ID). Then switch the model dropdown or check **Simulate primary outage** to watch AI Gateway route to the fallback model and display latency and token telemetry.

## Rollout and success metrics

- **Rollout:** PR Preview Deployments (behind Vercel Authentication) -> automated boundary tests (`npm test`) and prompt rubric -> mount `/support` behind CloudFront -> Rolling Releases canary (5% -> 25% -> 100%) -> instant alias rollback (`vercel rollback`) if accuracy or latency regresses.
- **Technical targets:** Zero static provider keys or DB passwords on Vercel; p95 latency under 2.5s; 100% of quoted prices backed by tool calls; per-turn token/cost visibility via AI Gateway.
- **Business targets:** Pilot goal of 25-35% tier-1 chat containment during Q4 without carrying seasonal headcount into Q1.

## Known limitations

- The VPC and Vault boundary is mocked with an external Supabase Postgres in this demo; production requires Secure Compute peering and Vault lease caching/failover handling.
- Strictly read-only. Refunds and order modifications stay in their OMS (human-in-the-loop writes via Vercel Workflows would be Phase 2).
- Runs on `openai/gpt-oss-120b` by default so the public demo works on the Gateway free tier; production should use a frontier model with `GATEWAY_ZDR="true"`.
- Uses a lightweight signed demo cookie in [lib/session.ts](lib/session.ts); production would validate the storefront's existing session cookie behind CloudFront.

## Running locally

```bash
npm install
cp .env.example .env.local
npx vercel link && npx vercel env pull .env.local
```

Start the in-memory Postgres (automatically seeded) in one terminal, then run Next.js in another:

```bash
npm run db:local
npm run dev
```

For an external Postgres, set `RETAILER_DATABASE_URL` in `.env.local` and run `npm run db:setup`.

## Tooling and validation

I used AI coding tools (Claude Code and Antigravity) to scaffold the TypeScript and Next.js code, then trimmed out an earlier version's auth database, chat history storage, and refund UI so Vercel stays stateless and easy to audit.

- `npm test` runs 11 in-process PGlite tests checking regional/effective-dated pricing, overlapping price conflicts, `available = on_hand - reserved`, read-only tool scope, cross-customer order isolation, and cookie verification.
- Manual prompt tests checked multi-step lookups, cross-customer order IDs, and Gateway model/failover routing.
- Platform notes from building this are in [docs/platform-feedback.md](docs/platform-feedback.md).
