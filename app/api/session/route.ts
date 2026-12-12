import {
  buildSessionCookie,
  isDemoCustomer,
  readSessionEmail,
} from "@/lib/session.ts";

/** Returns the active demo customer from the signed HTTP-only cookie. */
export async function GET(req: Request) {
  const email = readSessionEmail(req.headers.get("cookie"));
  return Response.json({ email });
}

/** Switches the signed demo customer cookie (or clears it when email is null). */
export async function POST(req: Request) {
  let email: string | null = null;
  try {
    const body = (await req.json()) as { email?: unknown };
    if (typeof body.email === "string" && body.email.length > 0) {
      if (!isDemoCustomer(body.email)) {
        return Response.json({ error: "Unknown demo account." }, { status: 400 });
      }
      email = body.email;
    }
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  return Response.json(
    { email },
    { headers: { "Set-Cookie": buildSessionCookie(email) } },
  );
}
