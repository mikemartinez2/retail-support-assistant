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

## Status

Early. See the commit history: the scenario and the boundary were written down before any
feature code, which is the order the decisions actually happened in.

## Running it

```bash
npm install
```

```bash
npm run dev
```
