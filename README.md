# Retail support assistant

An AI shopping-support assistant for a retailer whose systems of record stay where they
are.

> A regional retailer keeps pricing, inventory and orders on AWS and wants an AI
> assistant. **Nothing moves.** Vercel runs the assistant and reaches into their estate
> with short-lived credentials instead of a key in an environment variable.

Built as a Solutions Architect take-home. The scenario is a composite of retail and
distribution accounts rather than any one customer.

---

## The customer

Mid-market specialty retailer. ~$400M revenue, ~180 stores plus e-commerce, ~40,000 SKUs
with regional pricing, platform team of twelve.

| Layer | What they run today |
|---|---|
| Storefront | Next.js on **EKS**, behind **CloudFront** |
| Releases | **Jenkins**, two-week train, rollback is a redeploy |
| Data | **RDS Postgres** — pricing, inventory, orders — in a private VPC |
| Services | Internal order-status and loyalty **APIs**, VPC-only |
| Secrets | **Vault**, already the standard for every workload |
| Support | Human chat in business hours, a queue that triples in Q4 |

### The pain

Support cannot scale into peak without carrying the cost in January. Two internal AI
prototypes have already died at security review. And a copy change on the storefront
waits two weeks behind a monolith deploy.

### The two constraints that define the design

1. **Customer, pricing and order data does not leave the VPC or the region.** Legal and
   PCI scope.
2. **No long-lived model-provider API key in an environment variable.** This is what
   killed the second prototype.

These are not obstacles to work around. They are the architecture.

---

## Where Vercel fits: augment and connect

Replacing EKS would be risk with no return. The storefront works.

### What stays, and why

| Stays | Why |
|---|---|
| **EKS** | It works. Replacing a working platform buys nothing |
| **RDS Postgres** | Data residency. It is the system of record |
| **Internal order and loyalty APIs** | VPC-only by design, and that design is correct |
| **Vault** | Already the credential standard. Vercel authenticates *to* it |
| **CloudFront** | The assistant arrives behind the CDN they already run |
| **Their AWS commitment** | Named spend, and procurement will ask |

### What Vercel adds

| Primitive | Why | In this demo |
|---|---|---|
| **Next.js on Vercel** | The assistant experience, incremental, behind the existing CDN | Built |
| **AI Gateway** | One endpoint, model swap and failover, per-conversation cost. And OIDC instead of a provider key | Built |
| **Secure Compute** | The production path to RDS and the private APIs: isolated network, static IPs, VPC peering | **Boundary mocked, path named** |
| Fluid Compute | Active-CPU pricing on an agent that waits on models | Phase two |
| Rolling Releases + Instant Rollback | The answer to the Jenkins train | Phase two |

Three primitives, not eight. Fewer well-chosen pieces beat a catalog dump.

---

## The credential story

No credential lives on the Vercel side.

The function presents a short-lived, workload-scoped **OIDC token**. Vault validates the
claims and returns **dynamic database credentials** with a TTL. The model provider is
reached the same way through the Gateway, so there is no provider key in an environment
variable either.

One pattern answers both of security's objections.

---

## The rule this assistant is built on

**The model never quotes a price it did not read from the system of record.**

Every figure in an answer comes from a tool call against the retailer's data. The model
phrases the answer; it does not calculate it. In retail that is not an engineering
preference — a wrong price is a legal problem.

---

## How the rule is enforced

Not by asking the model nicely. In four layers, each one narrower than the last:

| Layer | File | What it makes impossible |
|---|---|---|
| The credential | `lib/credentials.ts` | The app holds no password. In production the credential is issued per workload, expires in minutes, and is read-only in the database grant |
| The SQL | `lib/retail/queries.ts` | Every statement the app can run is a constant in one file, all of them `SELECT`. Values travel as parameters. There is no path from model output to a statement |
| The tools | `lib/retail/tools.ts` | The only things the model can do. Money comes back pre-formatted so the model never divides by 100; "no price on file" comes back as an error that says *do not estimate one* |
| The instructions | `lib/agent.ts` | The weakest layer, and the only one a clever customer could argue with — which is why the three below it do the real work |

The fourth layer is the one everybody writes and the one nobody should rely on. That
ordering is the point.

### The awkward cases are the tested ones

`npm test` runs the schema and the real tool objects against Postgres compiled to WASM
(PGlite) — in-process, no Docker, no fixture database, so it runs in CI and on a laptop
with nothing installed.

What it pins down:

- A price is only true for a **region** and a **date**. The same shell is $279 in the
  south today, $319 in the mountains, and was $319 in the south three weeks ago. Same
  tool, same data, different answers
- Two prices in force at once is reported as **a data problem in the retailer's price
  table**, not silently resolved to the first row
- A region with no price returns an error, never an estimate
- `available` is on-hand minus reserved, computed in SQL. Reserved stock belongs to
  somebody else's order
- An order needs the order number **and** the matching email. The check is in the `WHERE`
  clause, because the model decides when to call that tool based on text a stranger typed
- A wrong email and a non-existent order return the **identical** refusal, so nobody can
  confirm an order number exists by watching which error comes back
- The price a customer was charged really does differ from today's price — otherwise the
  hardest demo question quietly stops demonstrating anything

What it does **not** test: whether the model follows its instructions. That needs a model
and costs money per run. The tools are the part that can be held still, so they are the
part under test — and the gap is worth asking about.

---

## Running it

```bash
npm install
```

The model is reached through the AI Gateway, so the one credential you need is a Vercel
link:

```bash
cp .env.example .env.local
```

```bash
npx vercel link && vercel env pull
```

For the database, either run the throwaway one — Postgres compiled to WASM, served over
the real wire protocol, schema and seed applied on start, nothing installed:

```bash
npm run db:local
```

...or point `RETAILER_DATABASE_URL` at a Postgres that is **not** hosted on Vercel and
load it yourself:

```bash
npm run db:setup
```

Then:

```bash
npm run dev
```

The deployed demo needs a hosted Postgres rather than `db:local`, because a function
that keeps its database in memory loses it on every cold start.

No provider SDK is imported and no provider API key exists in this project: the model is
a bare `provider/model` string resolved by the Gateway, which on Vercel authenticates
with the deployment's own OIDC token. Same pattern as the database credential, which is
the point.

| Command | |
|---|---|
| `npm run db:local` | Throwaway Postgres on 5432, schema and seed loaded. Development only |
| `npm run db:setup` | Applies `lib/db/schema.sql` and `lib/db/seed.sql` to a real Postgres |
| `npm test` | Schema and tool tests against PGlite. Needs no database and no model |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Production build |

### One wrinkle worth knowing

Relative imports carry an explicit `.ts` extension. Next resolves extensionless imports
like a bundler; Node's ESM loader does not guess, and the tests run under Node's native
type stripping rather than a test framework. Explicit extensions are the one spelling
both accept, which keeps the tests running the same files the app runs.
