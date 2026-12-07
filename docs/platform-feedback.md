# Notes on building this on Vercel

Asked for as part of the exercise, and written as I would write it for a vendor I
expected to keep using. Where I am critical it is about a specific page or a specific
behaviour, not a general grumble, and everything here is from building this thing over
about two days.

## What was genuinely good

**AI Gateway as a model string.** A bare `openai/gpt-oss-120b` with no provider SDK
imported is a smaller interface than I expected, and it made the model configuration
instead of code. I proved that the hard way: this demo was written against
`anthropic/claude-sonnet-5-5` and moved to a free-tier model when I decided not to buy
Gateway credit. That was one environment variable and no diff. For the customer argument
I am making, no provider key existing anywhere in the project matters more than the
routing does.

**OIDC federation is better than its billing.** A function exchanging its own token for
AWS credentials, on all plans, with a first-party package, is a strong answer to the
objection that kills most enterprise AI prototypes. It is also the thing I had the
hardest time finding, which is the one piece of real feedback I have.

**`next build` tells you the truth.** Seeing `/` marked static and `/api/chat` dynamic
made me check whether a value I was rendering should have been per-request. It should
not have been, but I would not have asked without the build output saying so.

**Error messages that name the fix.** The Cache Components rejection of
`export const runtime` told me the constraint and linked the migration note. I removed
the line in under a minute.

## What cost me time

**The RDS guide and the OIDC guide do not know about each other.** This is the main one.

`kb/guide/give-eve-agent-secure-access-to-aws-rds-database` is where you land for
"connect my agent to my private database." It says, correctly, to use *"short-lived,
least-privilege credentials instead of a long-lived password."* Its only sample is then
a static password in `DATABASE_URL`, and the page never says how to get a short-lived
credential. Meanwhile `docs/oidc/aws` has the actual pattern, including an RDS IAM
signer sample, and the RDS guide does not link to it.

So the capability exists and is good. The page that needs it does not mention it. I
spent a while concluding the platform had no answer here, and I was wrong, which is the
most annoying way to be wrong. One cross-link would fix it.

**The eve Data Analyst template asks for a big credential.** Its setup needs a
`DATABASE_URL` whose user *"can create schemas and roles, such as the database owner,"*
held as a required environment variable. It then creates a read-only runtime user whose
password is derived from the owner's password, so it does not rotate independently. That
is a reasonable trade for a template, but a database-owner credential in project config
is a harder sell at a security review than the static read-only password it replaces,
and the template does not flag that.

**The database side of RDS IAM auth is left to the reader.** The sample covers the
Vercel half well. It does not cover creating the IAM-enabled database user, the
`rds-db:connect` policy (the only permission example is the trust policy), SSL
requirements, or how pooling interacts with a token that expires. Passing
`signer.getAuthToken` uncalled is the detail that makes pooling work and it is easy to
miss. A short "and here is the AWS half" section would save people a support ticket.

**`AWS_REGION` not being stable by default** is documented, and I am glad it is, but it
fails in preview and not locally, which is the expensive direction. I would put it in the
RDS sample itself as a pinned `region`, where someone copying the snippet will see it.

## Smaller things

- Extensionless relative imports resolve under Next and not under Node's ESM loader.
  Since my tests run on Node's native type stripping rather than a framework, the two
  disagreed and I moved the whole repo to explicit `.ts` specifiers. Defensible either
  way, but the failure mode is a module-not-found at a path that visibly exists, which
  reads as a bug in your own code for longer than it should.
- `VERCEL_OIDC_TOKEN` is listed as build-time in the system environment variables page,
  while at runtime it arrives as a request header and cannot be read at module scope.
  Both facts are documented, on different pages, and the combination is what matters.

## What I would ask for

1. **Cross-link the RDS guide to `docs/oidc/aws`,** or inline the IAM signer pattern as
   the recommended option with the static password as the fallback. Right now the
   recommendation and the implementation live on pages that do not reference each other.
2. **A Vercel Connect connector shape for databases,** or an explicit statement that
   databases are out of scope for Connect and federation is the intended path. I spent
   time working out that Snowflake is the only database-ish connector and inferring the
   rest.
3. **Document the credential lifetime end to end.** The function token TTL is specified.
   The lifetime of the STS credentials and the RDS token are not, and they are what a
   security reviewer asks about first.
4. **Say what happens to a pooled connection when its token expires.** I believe the
   answer is that existing connections are unaffected and new ones re-sign, but I am
   inferring that from the shape of the API rather than reading it.

## One thing I changed my mind about

I started out intending to write that Vercel recommends short-lived database credentials
without providing a way to get them. That was wrong, and I only found out because I went
looking for the counter-evidence before publishing it. The accurate version is narrower
and more useful: the capability is there, on all plans, and the page where customers go
looking for it does not mention it.

Leaving that in because it is the more honest note, and because the fix is cheaper than
the one I was originally going to propose.
