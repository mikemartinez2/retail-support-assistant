import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { PostgresDialect } from "kysely";
import { randomBytes } from "node:crypto";
import { ASSISTANT_SCHEMA, assistantStore } from "./store.ts";

/**
 * Sign-in for the assistant.
 *
 * Email and password, which is what a retailer's storefront already has.
 * Not because it is the most interesting option but because the point of
 * authenticating here is not the login screen: it is that once a customer is
 * signed in, their identity reaches the tools from the SESSION and never
 * from the model.
 *
 * That is the part worth reviewing. Before this existed, the order-lookup
 * tool took an email address as a parameter, which meant the model could be
 * talked into passing somebody else's. The email was effectively a password,
 * and a guessable one. Now the tool takes an order number and nothing else,
 * and the customer it belongs to is read from the session on the server. A
 * prompt injection can make the model ask for anything it likes; it cannot
 * make it BE someone else, because whose data to read was never the model's
 * to decide.
 *
 * Better Auth rather than a hand-rolled session: Vercel's own guidance
 * points at it for public applications, and an interview submission about
 * credential handling is the last place to be writing a bespoke password
 * store. Vercel Passport is the other option they document, and it is aimed
 * at internal tools and backends rather than a retailer's customers.
 */

function secret(): string {
  const configured = process.env.BETTER_AUTH_SECRET;
  if (configured) return configured;

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "BETTER_AUTH_SECRET is not set. It signs session cookies and must be " +
        "a stable value in production, or every deploy signs everyone out.",
    );
  }

  // Development only, and random rather than a constant checked into the
  // repository. A hardcoded fallback secret is how example apps end up
  // signing real sessions. The cost is that sessions do not survive a
  // restart locally, which is the right way round for the trade to fail.
  const generated = randomBytes(32).toString("hex");
  console.warn(
    "[auth] BETTER_AUTH_SECRET is not set. Using a random development " +
      "secret, so sessions will not survive a restart. Set one in " +
      ".env.local to keep them.",
  );
  return generated;
}

/**
 * Built on first use rather than at module load.
 *
 * Constructing it eagerly would open a connection pool the moment anything
 * imported this file, including tooling that only wants to read the config.
 * The Better Auth CLI import is what surfaced it, but the same eagerness is
 * wrong in a serverless function: the pool should appear when a request
 * needs it, not when the module is evaluated.
 */
let instance: ReturnType<typeof build> | null = null;

export function getAuth() {
  if (!instance) instance = build();
  return instance;
}

/**
 * The configuration, exported separately from the instance.
 *
 * scripts/db-setup.mts hands this to the library's own migration planner to
 * create the auth tables, so the schema always matches the version of Better
 * Auth that is installed. The alternative was a checked-in SQL file that
 * drifts the first time the library adds a column.
 */
/**
 * Where this deployment thinks it lives.
 *
 * Without it Better Auth derives the origin from the incoming request, which
 * works until something depends on an absolute URL and then fails in a way
 * that points at the wrong place.
 *
 * Which URL depends on which environment, and getting this wrong is a real
 * bug rather than a detail. `VERCEL_URL` is the URL of one specific
 * deployment, something like `project-1rgb4i5c9.vercel.app`. Nobody visits
 * that in production; they visit the stable alias. Setting baseURL to the
 * deployment URL and then signing in on the alias means the Origin header
 * does not match what Better Auth was told to expect, and every sign-in
 * fails with "Invalid origin". It did.
 *
 * So: production authenticates against the stable production alias, and a
 * preview authenticates against itself, which keeps a preview deployment
 * from issuing cookies for production.
 *
 * Returning undefined locally is correct rather than lazy: there is no
 * stable localhost port to hardcode, and request-derived origin is right for
 * development.
 */
function baseUrl(): string | undefined {
  if (process.env.BETTER_AUTH_URL) return process.env.BETTER_AUTH_URL;

  if (process.env.VERCEL_ENV === "production") {
    const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    if (production) return `https://${production}`;
  }

  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return undefined;
}

/**
 * Every host this deployment can legitimately be reached on.
 *
 * One deployment answers on several names: its own immutable URL, the branch
 * alias, and in production the project alias. A customer can arrive at any
 * of them, and Better Auth rejects a request whose Origin is not one it
 * knows. Listing them is the fix; widening the check to accept anything
 * would not be.
 */
function trustedOrigins(): string[] {
  const hosts = [
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_URL,
  ];
  return [...new Set(hosts.filter(Boolean).map((h) => `https://${h}`))];
}

export function authOptions(): BetterAuthOptions {
  return {
    database: {
      // A Kysely dialect wrapping the pool rather than the pool itself.
      //
      // Passing the pool directly works and puts the auth tables in the
      // connection's default schema, which here would be the retailer's
      // `public`. The dialect form is what accepts `schemaName`, and that
      // option is the one worth having: it qualifies every statement Better
      // Auth issues, so the separation between the assistant's tables and
      // the retailer's does not depend on a `search_path` that some other
      // connection could set differently.
      //
      // The pool underneath is still the one from assistantStore(), so it is
      // still registered with attachDatabasePool.
      dialect: new PostgresDialect({ pool: assistantStore() }),
      type: "postgres",
      schemaName: ASSISTANT_SCHEMA,
    },
    secret: secret(),
    baseURL: baseUrl(),
    trustedOrigins: trustedOrigins(),
    emailAndPassword: {
      enabled: true,
      // No verification mail in a demo with no mail provider. Said out loud
      // because an unverified-email signup flow is a real decision and not
      // an oversight: a retailer would wire this to the mail service their
      // storefront already uses.
      requireEmailVerification: false,
    },
    // Must be last. It is what lets Better Auth set cookies from inside a
    // Next server action or route handler.
    plugins: [nextCookies()],
  };
}

function build() {
  return betterAuth(authOptions());
}

export type Session = Awaited<
  ReturnType<ReturnType<typeof getAuth>["api"]["getSession"]>
>;
