# Retail support assistant

An AI shopping-support assistant for a retailer whose systems of record stay where they
are.

> A regional retailer keeps pricing, inventory and orders on AWS and wants an AI
> assistant. **The system of record does not move.** Vercel runs the assistant and reads
> their estate in place, through short-lived credentials rather than a key in an
> environment variable.

Built as a Solutions Architect take-home. The scenario is a composite of retail and
distribution accounts rather than any one customer.

**Live: https://retail-support-assistant.vercel.app**

Sign in from the header with one click as `dana.reyes@example.com` or
`sam.okafor@example.com`, password `demo-password-2026`. Both are seeded demo accounts
holding nothing real, and the password is written here rather than hidden because that is
the honest way to ship a demo credential.

Three questions worth asking it, in order:

1. *Do you have the Ridgeline trail runners in a 10 wide? I'm near Austin.* One question,
   four lookups: stores, catalog, stock, price. Austin has to be resolved to a pricing
   region before the price means anything.
2. *Why was I charged more for the rain shell than it says now?* Signed in. The order
   remembers what it charged; the price table is effective-dated. Both numbers are true.
3. Then sign in as Dana and ask for order `SO-551030`, which is Sam's. The lookup runs
   and comes back empty, because the SQL is scoped to the session's email rather than to
   anything the conversation said. Another customer's order is indistinguishable from an
   order that does not exist.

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

## Who is asking, and why the model is not allowed to answer that

The first version of the order tool took an email address as a parameter:

```ts
getOrder({ orderId: "SO-558201", email: "dana.reyes@example.com" })
```

It read well and it was wrong. The model chose what went in that field, from
text a stranger typed, so the email was a password and a guessable one. A
customer who knew an order number could ask for somebody else's order, and so
could a prompt injection. Worse, the assistant had to ask people for an email
to "verify" them, which is exactly the habit a phishing page relies on.

Now the signature is:

```ts
getOrder({ orderId: "SO-558201" })
```

The customer comes from the session, read from the request cookies on the
server before the agent exists. `listMyOrders` takes no arguments at all. A
prompt injection can make the model say anything; it cannot make it *be*
someone else, because whose data to read was never the model's to decide.

Two of the tests exist specifically to hold that line: one signs in as one
customer and asks for another customer's real order number, and one asserts
that the refusal is byte-identical to the refusal for an order that does not
exist, so nobody can confirm an order number by watching which error comes
back. There is also a test asserting the tool's input schema has exactly one
field, because if an `email` parameter ever reappears the hole reopens
quietly.

### Two stores, not one

Signing in means storing something, and where it gets stored is a boundary
question.

| Store | Holds | Owner | Access |
|---|---|---|---|
| The retailer's Postgres | Pricing, inventory, orders | Them, in their VPC | Read-only, credential expires |
| The assistant's store | Accounts, sessions, conversations | This application | Read-write |

The second one did not exist before the assistant did, none of it is the
retailer's data, and none of it is in PCI scope, so it can live on Vercel's
side. Different environment variable, different pool, different grant.

Collapsing them into one database would have been less code and a worse
answer: a boundary with a single connection string through it is not a
boundary. Locally they may share a Postgres, with the assistant's tables in
their own `assistant` schema and a warning in the logs saying so.

Conversations are stored for signed-in customers only, tool calls included,
because "which lookups produced that answer" is the audit trail a retailer
will want six weeks later. Anonymous visitors can use everything except the
order tools and nothing they say is written down, since there is no account
to attach it to and inventing one to hold it would be worse.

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
| The identity | `lib/auth/index.ts`, `app/api/chat/route.ts` | Whose data gets read is taken from the session, not from a tool argument. The model has no way to name another customer |
| The instructions | `lib/agent.ts` | The weakest layer, and the only one a clever customer could argue with -- which is why the four below it do the real work |

The fourth layer is the one everybody writes and the one nobody should rely on. That
ordering is the point.

### The awkward cases are the tested ones

`npm test` runs 30 tests: the schema and the real tool objects against Postgres compiled
to WASM (PGlite), in-process, no Docker, no fixture database, so it runs in CI and on a
laptop with nothing installed.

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
- One signed-in customer cannot read another's order, using a real order number that
  does exist; the refusal is identical to the one for an order that does not; and
  `getOrder`'s input schema has exactly one field, so an `email` parameter cannot
  reappear without a test failing

What it does **not** test: whether the model follows its instructions. That needs a model
and costs money per run. The tools are the part that can be held still, so they are the
part under test -- and the gap is worth asking about.

---

## The interface

The claim this assistant makes is that every figure in an answer was read from the
retailer's database at the moment it was asked for. An interface that only prints the
answer asks you to take that on faith, so the lookups are shown with it.

Each answer carries its sources above the prose, in three levels. The first is a readable
line per lookup, `Checked stock for the trail runner in Austin`, which is what a support
lead reads. Expanding one shows the arguments and the shape of what came back. Behind a
second control is the raw payload, which is what an engineer reads when they do not
believe the first two. Nothing is hidden, and nothing is in your way.

While an answer is being produced the status line names the lookup that is running rather
than spinning. The header shows which credential path the deployment is using, and it says
`credential: env` on the demo, because a badge that always reads green is worth nothing.

The rest is ordinary care: one accent colour, system fonts, a dark theme that is a real
theme rather than inverted greys, focus rings that survive keyboard navigation, reduced
motion honoured, and the conversation list folded away on a narrow screen until there is
something in it. No component library. Every element here is Tailwind on plain HTML,
which is more code than importing a kit and the right trade for work I have to be able to
explain line by line.

## Running it

```bash
npm install
```

The model is reached through the AI Gateway, so the one credential you need is a Vercel
link:

```bash
npx vercel link && vercel env pull
```

Then, in one terminal, a throwaway Postgres. This is PGlite, which is Postgres compiled
to WASM, served over the real wire protocol. Nothing is installed and nothing persists:

```bash
npm run db:local
```

In another, point the app at it and set everything up. One command does the retailer's
schema and demo data, the assistant's own schema, the auth tables and two demo
customers:

```bash
cp .env.example .env.local
```

```bash
npm run db:setup
```

```bash
npm run dev
```

Sign in as **`dana.reyes@example.com`** with **`demo-password-2026`** to reach the order
tools. Products, stock and prices work without signing in. The second demo account is
`sam.okafor@example.com` with the same password, which is the one to use when showing
that one customer cannot read the other's orders.

Those credentials are in this README on purpose. The exercise allows test credentials for
a public demo, and a demo credential should be findable and obviously not protecting
anything, rather than hidden and looking like a mistake.

For anything beyond local work, point `RETAILER_DATABASE_URL` at a Postgres that is
**not** hosted on Vercel and run `npm run db:setup` against that instead. The deployed
demo needs this: `db:local` keeps its data in memory, so a function would lose it on
every cold start.

No provider SDK is imported and no provider API key exists in this project. The model is
a bare `provider/model` string resolved by the Gateway, which on Vercel authenticates
with the deployment's own OIDC token. Same pattern as the database credential, which is
the point.

**Which model this is running, since a demo should say.** The deployed version is set to
`openai/gpt-oss-120b`, which is on the Gateway's free tier. It handles the four-step
tool chain the demo depends on, and it is not the model I would ship to a customer. A
frontier model holds the "I cannot confirm that" discipline better under a question
designed to talk it out of the rule, and that discipline is most of the product.

Changing it is one environment variable and no code, which is the part of the Gateway
worth noticing. The same swap is how a customer moves providers after a price change or
an outage, and how you run an eval across three models before picking one. I would rather
show the seam working on a cheap model than claim a good one and have the reviewer take
my word for it.

| Command | |
|---|---|
| `npm run db:local` | Throwaway Postgres on 5432, `PGLITE_PORT` to move it. Development only |
| `npm run db:setup` | Retailer schema and seed, assistant schema, auth tables, demo users. Idempotent |
| `npm test` | 41 tests against PGlite in-process. Needs no database and no model |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | |
| `npm run build` | Production build |

## Deploying it

It is live at **https://retail-support-assistant.vercel.app**, running against a Supabase
Postgres in `us-east-2`. Supabase rather than a Vercel-hosted database on purpose: the
whole argument here is that the retailer's system of record stays in the retailer's
estate, and provisioning it through the platform it is supposed to be separate from would
undercut the point. The Supabase Vercel integration was declined for the same reason. It
syncs a long-lived Postgres credential from one platform's config into another's, which
is the exact move the customer's security team rejected twice.

```bash
vercel link
vercel env add RETAILER_DATABASE_URL --environment=production
npm run db:setup          # reads .env.local, seeds the retailer and auth schemas
vercel deploy --prod
```

Four variables, all set per environment: `RETAILER_DATABASE_URL`, `BETTER_AUTH_SECRET`,
`ASSISTANT_MODEL` and `CREDENTIAL_STRATEGY`. No provider API key, because the Gateway
authenticates with the deployment's own OIDC token.

### Rolling back

Every deployment keeps its own immutable URL and stays built. Production is an alias
pointing at one of them, so a rollback is an alias swap rather than a rebuild:

```bash
vercel rollback
```

That is seconds, not a CI run, and it is the answer to "what happens when the model
starts behaving badly after a deploy". The same property is why a preview URL per branch
is worth having: the retailer's security reviewer can be sent a working URL to poke at
without anything being promoted.

One default worth knowing, because it surprised me: the production alias is public, while
each deployment's own immutable URL sits behind Vercel Authentication. That is the right
way round, and it means a deployment URL pasted into a ticket does not quietly become a
second public copy of the app.

### Wrinkles worth knowing

**Relative imports carry an explicit `.ts` extension.** Next resolves extensionless
imports like a bundler; Node's ESM loader does not guess, and the tests run under Node's
native type stripping rather than a test framework. Explicit extensions are the one
spelling both accept, which keeps the tests running the same files the app runs.

**Three things only `next build` finds.** Worth knowing because each one looks like
working code. `export const runtime` is rejected outright with Cache Components enabled.
Anything that builds a connection pool at module scope runs during build, where there is
no database and should not be one, so the auth instance is created on first use and the
route handler resolves it per request. And `useState(() => crypto.randomUUID())` fails
prerendering, because the HTML it produces would not match hydration.

**Argument evaluation order decided whether the build worked.** In

```ts
await getAuth().api.getSession({ headers: await headers() })
```

`getAuth()` is evaluated first, to find `.api.getSession`, and only then the argument. So
the pool was being built before `headers()` was ever called, Next never saw a dynamic
API, and it tried to prerender a route that talks to a database. Reading the headers into
a variable first is the whole fix.
