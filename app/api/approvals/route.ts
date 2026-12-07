/**
 * The staff approval queue.
 *
 * Every protection in this application converges on this file, because this
 * is the only place a refund can be decided. Three things are true here and
 * none of them are true anywhere the model can reach:
 *
 *   1. The caller is identified from their session cookie on the server.
 *   2. Whether that caller is staff is decided by `isStaff` against the
 *      server's own configuration, not by anything in the request.
 *   3. The decision is a conditional UPDATE that only matches a row still
 *      pending, so two approvers racing cannot overwrite each other.
 *
 * There is no tool, no agent instruction and no model output that reaches
 * this route. A customer who talks the assistant into agreeing that they
 * deserve a refund has still only produced a pending row.
 */
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAuth } from "@/lib/auth/index.ts";
import { decide, isStaff, listDecided, listPending } from "@/lib/refunds.ts";

/**
 * A session, and whether it may decide.
 *
 * `headers()` is read into a variable before `getAuth()` is called. That
 * ordering is load-bearing: `getAuth()` is evaluated first when it appears
 * inside the argument list, so the pool would be built before Next ever sees
 * a dynamic API and it would try to prerender this route at build time.
 */
async function approver(): Promise<{ email: string } | null> {
  const h = await headers();
  const session = await getAuth().api.getSession({ headers: h });
  const email = session?.user.email ?? null;
  return isStaff(email) ? { email: email! } : null;
}

export async function GET() {
  const staff = await approver();
  if (!staff) {
    // The same answer for "not signed in" and "signed in but not staff". A
    // different message would tell a curious customer that the approval
    // screen exists and that they are one role away from it.
    return NextResponse.json({ error: "Not authorised" }, { status: 403 });
  }

  const [pending, decided] = await Promise.all([listPending(), listDecided()]);
  return NextResponse.json({ pending, decided, approver: staff.email });
}

export async function POST(req: Request) {
  const staff = await approver();
  if (!staff) {
    return NextResponse.json({ error: "Not authorised" }, { status: 403 });
  }

  const body = (await req.json().catch(() => null)) as {
    id?: unknown;
    status?: unknown;
    note?: unknown;
  } | null;

  const id = typeof body?.id === "string" ? body.id : null;
  const status =
    body?.status === "approved" || body?.status === "declined"
      ? body.status
      : null;
  if (!id || !status) {
    return NextResponse.json(
      { error: "Expected an id and a status of approved or declined" },
      { status: 400 },
    );
  }

  const note =
    typeof body?.note === "string" && body.note.trim()
      ? body.note.trim().slice(0, 500)
      : null;

  const request = await decide({
    id,
    status,
    decidedBy: staff.email,
    note,
  });

  if (!request) {
    // Either no such request, or somebody else decided it first. Both mean
    // this approver should re-read the queue before acting again.
    return NextResponse.json(
      { error: "That request is no longer pending. Reload the queue." },
      { status: 409 },
    );
  }

  return NextResponse.json({ request });
}
