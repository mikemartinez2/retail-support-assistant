# Platform Feedback: Building on Vercel

Notes collected while building this take-home demo on Vercel.

## What Worked Well

- **AI Gateway model strings:** Passing `"openai/gpt-oss-120b"` directly with no provider SDK imported made model switching and fallback (`providerOptions.gateway.models`) a pure configuration change. Moving from a paid model to the free tier required one environment variable edit and zero code diff.
- **OIDC federation on all plans:** Exchanging `VERCEL_OIDC_TOKEN` for short-lived cloud credentials with `@vercel/oidc-aws-credentials-provider` directly answers the #1 objection that stalls enterprise AI security reviews.
- **Clear build feedback:** `next build` surfaced static vs. dynamic route behavior immediately, which made it obvious when a route needed runtime headers instead of build-time evaluation.

## Friction Points

1. **The RDS guide and the AWS OIDC guide do not cross-link.**
   The RDS guide recommends short-lived credentials over static passwords, yet its code sample uses a static `DATABASE_URL` password and does not link to `docs/oidc/aws`, where the `@aws-sdk/rds-signer` pattern actually lives. One cross-link would save customers significant research time.
2. **AWS-side setup for RDS IAM auth is left out.**
   The Vercel snippet covers the function side well, but does not show the matching AWS prerequisites: enabling IAM auth on RDS, granting `rds-db:connect`, enforcing SSL, and passing `signer.getAuthToken` as a callback so new pool connections re-sign automatically when tokens expire.
3. **Database scope in Vercel Connect is ambiguous.**
   Vercel Connect is great for SaaS OAuth connectors (Slack, GitHub, Linear, Salesforce, Snowflake), whereas private VPC Postgres requires OIDC federation plus Secure Compute. Stating that boundary explicitly in the Connect docs would prevent confusion.
4. **End-to-end credential TTLs and pool expiry behavior.**
   The OIDC token TTL is documented, but the combined lifetime across STS credentials and RDS tokens (and how an active `pg` pool handles expiry on existing vs. new connections) is not clearly spelled out in one place.
