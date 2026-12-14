# Ridgeline Outfitters Support Assistant

A small AI shopping-support demo for a regional retailer whose data stays on AWS. Built as a Vercel Solutions Architect take-home.

**Live demo:** https://retail-support-assistant.vercel.app

## The scenario

Ridgeline Outfitters is a composite mid-market retailer with about $400M in revenue, about 180 stores, and about 40,000 SKUs with regional pricing. The storefront is Next.js on EKS behind CloudFront, and releases ship on a two-week Jenkins train. Pricing, inventory, and orders live in RDS Postgres inside a private VPC. Secrets are in HashiCorp Vault.

Support volume triples in Q4, so Ridgeline wants an AI assistant for stock, pricing, and order questions. Two internal prototypes already failed security review on two rules:
1. Pricing, inventory, and order data stays inside their AWS VPC. No database replica or customer data sync.
2. No static LLM provider API keys or database passwords in environment variables.

## Architecture (Augment and Connect)

EKS, RDS, CloudFront, Vault, and the VPC-only APIs stay on AWS. Vercel runs a stateless, read-only assistant behind CloudFront and reaches back into AWS only for the rows a question needs.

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

### Why Vault OIDC here, and when I would use RDS IAM instead

Vercel supports native AWS OIDC federation (`@vercel/oidc-aws-credentials-provider` + `@aws-sdk/rds-signer`) for short-lived RDS tokens. For a customer without Vault, I would use RDS IAM auth and skip the extra component. Ridgeline already runs Vault for every workload and also needs access to VPC-only APIs, so authenticating Vercel's OIDC token to Vault keeps everything on one credential model.

This public demo has no customer VPC or Vault cluster to connect to. `CREDENTIAL_STRATEGY` runs as `env` against an external Supabase Postgres in `us-east-2`, outside Vercel. The credential seam is in [lib/credentials.ts](lib/credentials.ts).

## Vercel primitives used

- **AI Gateway:** One endpoint authenticated with Vercel's OIDC token, so there are no provider API keys. It handles live model switching, automatic provider failover (`providerOptions.gateway.models`), usage tagging, and optional Zero Data Retention (`GATEWAY_ZDR="true"`). Trade-off: an extra gateway hop in front of the model providers.
- **AI SDK (`ToolLoopAgent`):** Runs a bounded loop (`stepCountIs(8)`) over 6 read-only, Zod-typed SQL tools in [lib/retail/tools.ts](lib/retail/tools.ts) and streams tool provenance with each answer. Trade-off: the step count has to be capped to control token spend.
- **Fluid Compute:** Active CPU billing, so the customer does not pay for wall-clock time while the function waits on LLM streaming. `attachDatabasePool` in [lib/db/client.ts](lib/db/client.ts) drains Postgres connections cleanly. Trade-off: a small per-instance pool (`max: 2`) to stay inside RDS connection limits.
- **Secure Compute + OIDC:** A dedicated production network path into RDS and Vault, with static egress IPs and AWS VPC peering. Trade-off: requires the Enterprise plan and VPC coordination with their network team before go-live.

*(Phase 2: Preview Deployments, Rolling Releases, and Instant Rollback to replace the two-week Jenkins release train.)*

## Trying the demo

Stock and price questions need no login. To test server-side session scoping, click **Dana Reyes** or **Sam Okafor** in the header. The session is a signed HTTP-only cookie.

1. **Stock + regional price (Guest):** *"Do you have the Ridgeline trail runners in a 10 wide? I'm near Austin."*
2. **Regional promo (Guest):** *"How much is the Stormline rain shell in Austin vs Denver?"* ($279.00 south promo vs $319.00 mountain list).
3. **Historical order vs today's price (Dana Reyes):** *"Why was I charged more for the rain shell than it says now?"* ($319.00 paid vs $279.00 today).
4. **Order isolation + Gateway failover (Dana Reyes):** Ask *"What is the status of order SO-551030?"* It is Sam's order, so it returns the same not-found result as a fake ID. Then switch the model dropdown or check **Simulate primary outage**. AI Gateway routes to the fallback model and shows latency and token telemetry.

## Rollout and success metrics

- **Rollout:** PR Preview Deployments behind Vercel Authentication, then automated boundary tests (`npm test`) and a prompt rubric, then `/support` mounted behind CloudFront, then a Rolling Releases canary (5% -> 25% -> 100%). If accuracy or latency regresses, roll back the alias with `vercel rollback`.
- **Technical targets:** zero static provider keys or DB passwords on Vercel, p95 latency under 2.5s, every quoted price backed by a tool call, and per-turn token and cost visibility through AI Gateway.
- **Business targets:** 25-35% tier-1 chat containment during the Q4 pilot, without carrying seasonal headcount into Q1.

## Known limitations

- The demo stands in for the VPC and Vault boundary with an external Supabase Postgres. Production needs Secure Compute peering, Vault lease caching, and failover handling.
- Strictly read-only. Refunds and order changes stay in their OMS. Human-in-the-loop writes through Vercel Workflows would be Phase 2.
- Defaults to `openai/gpt-oss-120b` so the public demo runs on the Gateway free tier. Production should use a frontier model with `GATEWAY_ZDR="true"`.
- Uses a lightweight signed demo cookie in [lib/session.ts](lib/session.ts). Production would validate the storefront's existing session cookie behind CloudFront.

## Running locally

```bash
npm install
cp .env.example .env.local
npx vercel link && npx vercel env pull .env.local
```

Start the in-memory Postgres (seeded automatically) in one terminal, then run Next.js in another:

```bash
npm run db:local
npm run dev
```

For an external Postgres, set `RETAILER_DATABASE_URL` in `.env.local` and run `npm run db:setup`.

## Tooling and validation

I used AI coding tools (Claude Code and Antigravity) to scaffold the TypeScript and Next.js code. I then removed an earlier version's auth database, chat history storage, and refund UI to keep the Vercel side stateless and easy to audit.

- `npm test` runs 11 in-process PGlite tests covering regional and effective-dated pricing, overlapping price conflicts, `available = on_hand - reserved`, read-only tool scope, cross-customer order isolation, and cookie verification.
- Manual prompt tests covered multi-step lookups, cross-customer order IDs, and Gateway model and failover routing.
- Platform notes from the build are in [docs/platform-feedback.md](docs/platform-feedback.md).
