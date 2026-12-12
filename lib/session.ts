import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Lightweight signed-cookie session for the demo.
 *
 * In production, Vercel validates the retailer's existing storefront session
 * cookie or JWT behind CloudFront so there is no second user database to sync.
 * Here we sign a tiny HTTP-only cookie with HMAC-SHA256 so customer identity
 * still comes from the server cookie rather than from the chat prompt.
 */

export const SESSION_COOKIE = "ridgeline_demo_session";

export const DEMO_CUSTOMERS = [
  { email: "dana.reyes@example.com", name: "Dana Reyes", note: "2 orders" },
  { email: "sam.okafor@example.com", name: "Sam Okafor", note: "1 order" },
] as const;

const ALLOWED_EMAILS = new Set<string>(DEMO_CUSTOMERS.map((c) => c.email));

function signingSecret(): string {
  return process.env.SESSION_SECRET ?? "ridgeline-demo-signing-secret";
}

function sign(value: string): string {
  return createHmac("sha256", signingSecret()).update(value).digest("base64url");
}

function encode(email: string): string {
  return `${email}.${sign(email)}`;
}

function decode(raw: string): string | null {
  const sep = raw.lastIndexOf(".");
  if (sep <= 0) return null;

  const email = raw.slice(0, sep);
  const sig = raw.slice(sep + 1);
  if (!ALLOWED_EMAILS.has(email)) return null;

  const expected = sign(email);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return email;
}

export function isDemoCustomer(email: string): boolean {
  return ALLOWED_EMAILS.has(email);
}

/** Read and verify the signed customer email from a Request Cookie header. */
export function readSessionEmail(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      return decode(decodeURIComponent(rest.join("=")));
    }
  }
  return null;
}

/** Build the Set-Cookie header to sign in as a demo customer or sign out. */
export function buildSessionCookie(email: string | null): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  if (!email) {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  }
  const token = encodeURIComponent(encode(email));
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`;
}
