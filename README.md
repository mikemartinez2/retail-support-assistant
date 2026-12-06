# Retail support assistant

An AI shopping-support assistant for a retailer whose systems of record stay where they
are.

> A regional retailer keeps pricing, inventory and orders on AWS and wants an AI
> assistant. **The system of record does not move.** Vercel runs the assistant and reads
> their estate in place, through short-lived credentials rather than a key in an
> environment variable.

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
| Data | **RDS Postgres** -- pricing, inventory, orders -- in a private VPC |
| Services | Internal order-status and loyalty **APIs**, VPC-only |
| Secrets | **Vault**, already the standard for every workload |
| Support | Human chat in business hours, a queue that triples in Q4 |

### The pain

Support cannot scale into peak without carrying the cost in January. Two internal AI
prototypes have already died at security review. And a copy change on the storefront
waits two weeks behind a monolith deploy.

### The two constraints that define the design

1. **The system of record stays in their VPC and their region.** No replica, no export,
   no nightly sync, no vector index built from their customer data. Legal and PCI scope.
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

## What actually crosses the boundary

Worth being exact about, because "nothing leaves" is the claim every AI vendor makes and
it is almost never true. It is not true here either.

**What never crosses:** the database itself. There is no replica on Vercel, no ETL job, no
embedding of their catalog or their customer records, no copy of anything that outlives a
single request.

**What does cross:** the rows one question needs, for as long as it takes to answer it.
Ask what a jacket costs and one price row reaches the model, because a model that cannot
see the price cannot tell you the price. That is inherent to retrieval-augmented
generation and no architecture removes it.

So the controls are on the volume and the lifetime of what crosses, not on pretending
nothing does:

| Control | Effect |
|---|---|
| Narrow tools, not SQL access | The model receives the rows a named question needs. There is no tool that returns a table |
| Tools scoped to one customer | Order data is reachable only for the signed-in customer, and identity comes from the session rather than from anything the model can say |
| AI Gateway with zero data retention | Prompts and completions are not retained by the Gateway or the provider |
| Read-only credential | Enforced in the database grant, not in the application |

The honest summary for a security review: **their system of record stays theirs, and the
assistant sees a few rows at a time with no memory of them on the provider's side.** That
is a claim that survives the follow-up question. "Nothing leaves" does not.

---

## The credential story

No credential lives on the Vercel side.

The function presents a short-lived, workload-scoped **OIDC token**. Vault validates the
claims and returns **dynamic database credentials** with a TTL. The model provider is
reached the same way through the Gateway, so there is no provider key in an environment
variable either.

One pattern answers both of security's objections.

### Why not Vercel Connect

Because Connect is the right answer for the other half of this problem, and naming where
it stops is the point.

[Vercel Connect](https://vercel.com/kb/guide/vercel-connect) is Vercel's own version of
this argument, and it is a good one: *"Request tokens at runtime and avoid persisting them
in long-lived environment variables"*, *"Prefer OIDC over access tokens"*, and a refresh
token held on Vercel's infrastructure that the application never sees. For this retailer's
**SaaS** leg, the loyalty platform and the ticketing system, Connect is what I would use
and I would not build anything.

It does not cover the leg this demo is about. Connect's managed connectors are Slack,
GitHub, Linear, Microsoft, Snowflake and Salesforce, plus custom OAuth or an API key.
There is no connector for Postgres in a customer's VPC, and an OAuth flow is the wrong
shape for a database credential anyway.

So the split is deliberate:

| Leg | Credential path |
|---|---|
| Model provider | **AI Gateway**, authenticated by the deployment's OIDC token |
| SaaS systems | **Vercel Connect**, one connector per environment, least scope |
| Postgres in their VPC | **OIDC into Vault**, dynamic credentials with a TTL, over Secure Compute |

Same principle on all three: the workload proves who it is and is handed something that
expires.

### Why Vault and not RDS IAM authentication

This is the question I would ask if someone brought me this design, so it belongs in the
document rather than in my head.

Vercel documents a native path to exactly the same outcome, and it is good. A function
exchanges its OIDC token for AWS credentials through
[`AssumeRoleWithWebIdentity`](https://vercel.com/docs/oidc/aws), then signs an RDS IAM
auth token and uses it as the database password:

```ts
const signer = new Signer({
  credentials: awsCredentialsProvider({ roleArn: process.env.AWS_ROLE_ARN!, ... }),
  hostname, port, username,
});
const pool = new Pool({ password: signer.getAuthToken, ... });
```

No stored password, on all plans, with Vercel's own package. **For most customers that is
the right answer and I would not introduce Vault to get it.**

I chose Vault for this customer for three reasons specific to them:

| | |
|---|---|
| **They already run it** | Vault is their existing standard for every workload. RDS IAM auth would give them a second credential model to audit alongside the one they already have. The cheapest architecture is usually the one that adds no new concepts |
| **RDS is not the only target** | The scenario also has VPC-only order-status and loyalty APIs. RDS IAM auth covers RDS. Vault covers the database and the internal APIs with one authentication path |
| **Different guarantee** | RDS IAM auth issues a token for a database user that already exists, so somebody still creates that user and manages its grants. Vault's database engine creates the user per lease and drops it on expiry. For a security team that killed two prototypes, "the account did not exist an hour ago and will not exist in an hour" is a stronger sentence than "the password is short-lived" |

**The trade-off I am accepting:** Vault is a dependency on the critical path, and if Vault
is unreachable the assistant is down. RDS IAM auth has one less moving part. I would take
the IAM path for a customer without an existing Vault investment, and I would say so in
the room rather than defend the more complicated design.

What I would tell them before kickoff is in the limitations section, and my notes on
Vercel's own documentation of all this are in `docs/platform-feedback.md`.

---

## The rule this assistant is built on

**The model never quotes a price it did not read from the system of record.**

Every figure in an answer comes from a tool call against the retailer's data. The model
phrases the answer; it does not calculate it. In retail that is not an engineering
preference -- a wrong price is a legal problem.

---

## How the rule is enforced

Not by asking the model nicely. In four layers, each one narrower than the last:

| Layer | File | What it makes impossible |
|---|---|---|
| The credential | `lib/credentials.ts` | The app holds no password. In production the credential is issued per workload, expires in minutes, and is read-only in the database grant |
| The SQL | `lib/retail/queries.ts` | Every statement the app can run is a constant in one file, all of them `SELECT`. Values travel as parameters. There is no path from model output to a statement |
| The tools | `lib/retail/tools.ts` | The only things the model can do. Money comes back pre-formatted so the model never divides by 100; "no price on file" comes back as an error that says *do not estimate one* |
| The instructions | `lib/agent.ts` | The weakest layer, and the only one a clever customer could argue with -- which is why the three below it do the real work |

The fourth layer is the one everybody writes and the one nobody should rely on. That
ordering is the point.

### The awkward cases are the tested ones

`npm test` runs the schema and the real tool objects against Postgres compiled to WASM
(PGlite) -- in-process, no Docker, no fixture database, so it runs in CI and on a laptop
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
- The price a customer was charged really does differ from today's price -- otherwise the
  hardest demo question quietly stops demonstrating anything

What it does **not** test: whether the model follows its instructions. That needs a model
and costs money per run. The tools are the part that can be held still, so they are the
part under test -- and the gap is worth asking about.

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

For the database, either run the throwaway one -- Postgres compiled to WASM, served over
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
