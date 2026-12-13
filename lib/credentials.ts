/**
 * Credential seam for the retailer's Postgres.
 *
 * Production target ("vault-oidc"): exchange VERCEL_OIDC_TOKEN with HashiCorp Vault
 * over Secure Compute VPC peering for a short-lived read-only Postgres lease.
 * AWS alternative ("aws-rds-iam"): exchange VERCEL_OIDC_TOKEN via AWS STS and sign
 * an RDS IAM token per connection (simpler when a customer does not run Vault).
 * Demo path ("env"): reads RETAILER_DATABASE_URL so the query layer stays unchanged.
 */

export type CredentialStrategy = "env" | "vault-oidc" | "aws-rds-iam";

export interface DatabaseCredential {
  url: string;
  expiresAt: Date | null;
  strategy: CredentialStrategy;
}

export function credentialStrategy(): CredentialStrategy {
  const configured = process.env.CREDENTIAL_STRATEGY;
  if (configured === "vault-oidc" || configured === "aws-rds-iam") {
    return configured;
  }
  return "env";
}

export async function getDatabaseCredential(): Promise<DatabaseCredential> {
  switch (credentialStrategy()) {
    case "vault-oidc":
      throw new Error(
        "vault-oidc is the documented production path and is not wired to a live Vault cluster in this demo.",
      );
    case "aws-rds-iam":
      throw new Error(
        "aws-rds-iam is documented for AWS accounts without Vault and is not wired in this demo.",
      );
    default: {
      const url = process.env.RETAILER_DATABASE_URL;
      if (!url) {
        throw new Error(
          "RETAILER_DATABASE_URL is not set. Run `npm run db:local` or point it at an external Postgres.",
        );
      }
      return { url, expiresAt: null, strategy: "env" };
    }
  }
}

/** Returns only the DB hostname (never credentials) for the header status bar. */
export function databaseHostLabel(): string {
  const raw = process.env.RETAILER_DATABASE_URL;
  if (!raw) return "unconfigured";
  try {
    return new URL(raw).hostname;
  } catch {
    return "external-postgres";
  }
}
