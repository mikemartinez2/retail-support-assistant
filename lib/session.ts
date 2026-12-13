import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * HMAC-signed HTTP-only cookie for the demo persona switcher.
 * In production, Vercel validates the storefront's existing session cookie behind CloudFront.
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
