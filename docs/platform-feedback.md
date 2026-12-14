# Platform feedback

## What worked well
- The AI Gateway takes plain model strings like `"openai/gpt-oss-120b"` with no provider SDK, so swapping models or adding failover is a config change. Moving to the free tier took one env var and no code edits.
- OIDC federation is available on every plan. Exchanging `VERCEL_OIDC_TOKEN` for short-lived AWS credentials removes static cloud keys, which are usually the first thing an enterprise security review blocks on.
- `next build` listed static and dynamic routes up front and caught client/server boundary issues at build time.

## What could be better
1. Cross-link the RDS and AWS OIDC guides. The RDS guide recommends short-lived credentials, but its example uses a static `DATABASE_URL` and never links to `docs/oidc/aws`, where the `@aws-sdk/rds-signer` pattern lives.
2. State the database scope at the top of the Vercel Connect docs. Connect handles SaaS OAuth tools well, but private VPC Postgres needs OIDC plus Secure Compute. Saying that first would stop readers with a private database from starting in the wrong place.
3. Document token lifetimes and connection pools together in one place. OIDC token TTL is documented, but nothing explains how STS and RDS token lifetimes interact with an active `pg` pool, where existing and new connections behave differently.