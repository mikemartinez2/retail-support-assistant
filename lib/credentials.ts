/**
 * How this application gets a credential for the retailer's database.
 *
 * This file is the architecture. Everything else is plumbing around it.
 *
 * The customer's security team killed two previous AI prototypes over one
 * objection: a long-lived credential sitting in an environment variable on a
 * platform they do not operate. Any design that answers "where does the
 * password live" with "in the app's config" loses that review again.
 *
 * So the production path holds no credential at all:
 *
 *   1. The Vercel Function presents its own OIDC token. Vercel signs it; it
 *      is short-lived and scoped to this workload, and nothing issues it to
 *      anyone else.
 *   2. Vault validates the claims against a trusted JWT auth role -- issuer,
 *      audience, project, environment -- and decides whether this workload
 *      may ask.
 *   3. Vault returns DYNAMIC database credentials with a TTL measured in
 *      minutes. They are created on request and revoked on expiry.
 *   4. The function connects over Secure Compute, which gives it a static
 *      egress IP and VPC peering into the retailer's private network. The
 *      database never gets a public interface.
 *
 * The credential that would have been stolen does not exist, and the one that
 * does exist expires before it is worth stealing.
 *
 * WHAT THIS DEMO ACTUALLY DOES, said plainly rather than left to be found:
 * the demo runs the `env` strategy. There is no Vault and no VPC in a
 * take-home. The seam is real, though -- the application asks for a
 * credential rather than reading one, so moving to the Vault path is
 * implementing an interface, not rewriting the data layer.
 *
 * The same argument applies to the model provider. No provider API key lives
 * here either: calls go through the AI Gateway, which resolves auth from the
 * deployment's own OIDC token. One pattern, both objections.
 */

export type CredentialStrategy = "env" | "vault-oidc";

export interface DatabaseCredential {
  /** Postgres connection string. Treat as secret; never log it. */
  url: string;
  /** When this credential stops working, if it ever does. */
  expiresAt: Date | null;
  /** Which path produced it, so the UI can be honest about what it is. */
  strategy: CredentialStrategy;
}

/**
 * Demo path: a connection string from the environment.
 *
 * Exactly the thing the production design exists to avoid, which is why it is
 * named `env` rather than something that sounds safe.
 */
function fromEnvironment(): DatabaseCredential {
  const url = process.env.RETAILER_DATABASE_URL;
  if (!url) {
    throw new Error(
      "RETAILER_DATABASE_URL is not set. This is the demo credential path; " +
        "see lib/credentials.ts for the production one.",
    );
  }
  return { url, expiresAt: null, strategy: "env" };
}

/**
 * Production path, deliberately not wired up.
 *
 * Writing a fake Vault client would be worse than leaving this honest: it
 * would look implemented in a repo whose history is being read, and there is
 * nothing to validate it against. The exchange it would perform:
 *
 *   POST ${VAULT_ADDR}/v1/auth/jwt/login
 *     { role: "vercel-retail-assistant", jwt: <VERCEL_OIDC_TOKEN> }
 *   -> client_token
 *
 *   GET ${VAULT_ADDR}/v1/database/creds/retail-readonly
 *     X-Vault-Token: <client_token>
 *   -> { username, password, lease_duration }
 *
 * The lease duration is the cache key. Credentials get reused until shortly
 * before expiry and then re-fetched, because putting a Vault round trip in
 * front of every query would add a dependency to the hot path and a new way
 * for the assistant to be down. That cache, and what happens when Vault is
 * unreachable, is the part worth asking about in review.
 */
function fromVaultViaOidc(): never {
  throw new Error(
    "The vault-oidc strategy is the documented production path and is not " +
      "implemented in this demo. See lib/credentials.ts.",
  );
}

export function credentialStrategy(): CredentialStrategy {
  return process.env.CREDENTIAL_STRATEGY === "vault-oidc" ? "vault-oidc" : "env";
}

export async function getDatabaseCredential(): Promise<DatabaseCredential> {
  return credentialStrategy() === "vault-oidc"
    ? fromVaultViaOidc()
    : fromEnvironment();
}
