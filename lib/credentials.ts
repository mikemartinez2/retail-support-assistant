/**
 * Database credential seam for the retailer's Postgres.
 *
 * Production target (Vault + OIDC over Secure Compute):
 *   1. Vercel Function sends its short-lived VERCEL_OIDC_TOKEN to Vault JWT auth.
 *   2. Vault validates the issuer, project, and environment claims.
 *   3. Vault issues a dynamic read-only Postgres credential with a short TTL.
 *   4. Vercel connects over Secure Compute (static egress IPs + AWS VPC peering).
 *
 * Alternative for AWS accounts without Vault:
 *   Exchange VERCEL_OIDC_TOKEN via AWS STS AssumeRoleWithWebIdentity
 *   (@vercel/oidc-aws-credentials-provider) and sign an RDS IAM auth token
 *   (@aws-sdk/rds-signer) on each new pool connection.
 *
 * Demo path:
 *   Uses RETAILER_DATABASE_URL ("env") because there is no live Vault or private
 *   VPC in a take-home. Keeping this interface separate means moving to Vault or
 *   RDS IAM replaces one function instead of the query layer.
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

/**
 * Safe display label for the external database host (no credentials exposed).
 * Shown in the UI boundary bar so reviewers can see which external host is queried.
 */
export function databaseHostLabel(): string {
  const raw = process.env.RETAILER_DATABASE_URL;
  if (!raw) return "unconfigured";
  try {
    return new URL(raw).hostname;
  } catch {
    return "external-postgres";
  }
}
