"use client";

/**
 * The approver's screen.
 *
 * Designed around one question: can a support lead decide this in a few
 * seconds without opening another system? So every row carries what was
 * ordered, what the customer actually paid, their reason in their own words,
 * and how long it has been waiting. The amount is the figure computed when
 * the request was raised, so it cannot have drifted while the row sat here.
 *
 * Declining asks for a note and approving does not. That asymmetry is
 * deliberate: an approval explains itself, a refusal is the one the customer
 * will ring up about.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AuthPanel } from "../auth-panel.tsx";

interface RefundRequest {
  id: string;
  email: string;
  orderId: string;
  variantSku: string;
  productName: string;
  quantity: number;
  amountCents: number;
  reason: string;
  status: "pending" | "approved" | "declined";
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

function waiting(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export function Approvals() {
  const [pending, setPending] = useState<RefundRequest[]>([]);
  const [decided, setDecided] = useState<RefundRequest[]>([]);
  const [approver, setApprover] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "denied" | "error">(
    "loading",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/approvals")
      .then(async (res) => {
        if (res.status === 403) {
          setState("denied");
          return;
        }
        if (!res.ok) {
          setState("error");
          return;
        }
        const body = (await res.json()) as {
          pending: RefundRequest[];
          decided: RefundRequest[];
          approver: string;
        };
        setPending(body.pending);
        setDecided(body.decided);
        setApprover(body.approver);
        setState("ready");
      })
      .catch(() => setState("error"));
  }, []);

  useEffect(load, [load]);

  async function act(id: string, status: "approved" | "declined") {
    setBusy(id);
    setConflict(null);
    try {
      const res = await fetch("/api/approvals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, status, note: notes[id] ?? null }),
      });
      if (res.status === 409) {
        // Somebody else got there first. Reloading is the honest response:
        // the queue this person is looking at is stale.
        setConflict("Somebody else decided that one. Queue reloaded.");
        load();
        return;
      }
      if (!res.ok) {
        setConflict("That did not go through. Try again.");
        return;
      }
      load();
    } finally {
      setBusy(null);
    }
  }

  if (state === "loading") {
    return <Shell>Loading the queue.</Shell>;
  }

  if (state === "denied") {
    return (
      <Shell>
        <h1 className="text-base font-semibold">Refund approvals</h1>
        <p className="mt-2 max-w-prose text-sm text-text-muted">
          This screen is for support staff. Sign in with a staff account to
          use it.
        </p>
        <p className="mt-3 max-w-prose text-sm text-text-muted">
          In this demo that is{" "}
          <code className="font-mono">priya.raman@ridgeline.example</code> with
          the same password as the customer accounts. Signing in as a customer
          gets you this screen, which is the point of it.
        </p>
        <p className="mt-4 max-w-prose text-xs text-text-subtle">
          Staff are listed in the <code>STAFF_EMAILS</code> environment
          variable in this demo. A real deployment reads the role from the
          retailer&rsquo;s own identity provider, where support staff already
          exist.
        </p>
      </Shell>
    );
  }

  if (state === "error") {
    return <Shell>The queue could not be loaded.</Shell>;
  }

  return (
    <Shell>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-base font-semibold">Refund approvals</h1>
        <p className="text-xs text-text-subtle">
          Signed in as {approver}. {pending.length} waiting.
        </p>
      </header>

      <p className="mt-2 max-w-prose text-sm text-text-muted">
        The assistant raised each of these on a customer&rsquo;s behalf. It
        cannot approve one. The amount is what the customer was charged at the
        time of the order, calculated when the request was raised.
      </p>

      {conflict && (
        <p
          role="alert"
          className="mt-4 rounded-card border border-edge bg-danger-subtle px-3 py-2 text-sm text-danger"
        >
          {conflict}
        </p>
      )}

      <section className="mt-6">
        {pending.length === 0 ? (
          <p className="rounded-card border border-edge bg-surface-sunken px-3 py-6 text-center text-sm text-text-subtle">
            Nothing waiting.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {pending.map((r) => (
              <li
                key={r.id}
                className="rounded-card border border-edge bg-surface-raised p-4"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h2 className="text-sm font-medium">
                    {r.productName}{" "}
                    <span className="font-normal text-text-muted">
                      &times;{r.quantity}
                    </span>
                  </h2>
                  <span className="font-mono text-sm">
                    {money(r.amountCents)}
                  </span>
                </div>

                <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-text-muted">
                  <div className="flex gap-1.5">
                    <dt className="text-text-subtle">Order</dt>
                    <dd className="font-mono">{r.orderId}</dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-text-subtle">Item</dt>
                    <dd className="font-mono">{r.variantSku}</dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-text-subtle">Customer</dt>
                    <dd>{r.email}</dd>
                  </div>
                  <div className="flex gap-1.5">
                    <dt className="text-text-subtle">Waiting</dt>
                    <dd>{waiting(r.createdAt)}</dd>
                  </div>
                </dl>

                <blockquote className="mt-3 border-l-2 border-edge pl-3 text-sm text-text">
                  {r.reason}
                </blockquote>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <label htmlFor={`note-${r.id}`} className="sr-only">
                    Note for {r.orderId}
                  </label>
                  <input
                    id={`note-${r.id}`}
                    value={notes[r.id] ?? ""}
                    onChange={(e) =>
                      setNotes((n) => ({ ...n, [r.id]: e.target.value }))
                    }
                    placeholder="Note, required to decline"
                    className="min-w-0 flex-1 rounded-sm border border-edge bg-surface px-2.5 py-1.5 text-xs text-text placeholder:text-text-subtle focus:border-edge-strong focus:outline-none"
                  />
                  <button
                    disabled={busy === r.id}
                    onClick={() => void act(r.id, "approved")}
                    className="shrink-0 rounded-sm bg-accent px-3 py-1.5 text-xs font-medium text-accent-text transition hover:opacity-90 disabled:opacity-40"
                  >
                    Approve {money(r.amountCents)}
                  </button>
                  <button
                    disabled={busy === r.id || !(notes[r.id] ?? "").trim()}
                    title={
                      (notes[r.id] ?? "").trim()
                        ? undefined
                        : "A note is required to decline"
                    }
                    onClick={() => void act(r.id, "declined")}
                    className="shrink-0 rounded-sm border border-edge px-3 py-1.5 text-xs font-medium text-text-muted transition hover:border-edge-strong hover:text-text disabled:opacity-40"
                  >
                    Decline
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {decided.length > 0 && (
        <section className="mt-8">
          <h2 className="text-[11px] font-medium uppercase tracking-wide text-text-subtle">
            Recently decided
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5">
            {decided.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-sm border border-edge px-3 py-2 text-xs text-text-muted"
              >
                <span
                  className={
                    r.status === "approved" ? "text-accent" : "text-text-subtle"
                  }
                >
                  {r.status}
                </span>
                <span className="font-mono">{r.orderId}</span>
                <span className="font-mono">{money(r.amountCents)}</span>
                <span>{r.email}</span>
                <span className="ml-auto text-text-subtle">
                  by {r.decidedBy}
                </span>
                {r.decisionNote && (
                  <span className="w-full text-text-subtle">
                    {r.decisionNote}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Shell>
  );
}

/**
 * The same sign-in control the customer side uses, on purpose.
 *
 * A staff member arriving at this URL signed out needs a way in, and the
 * first version of this screen told them to sign in without giving them
 * anywhere to do it. Reusing AuthPanel also keeps there being exactly one
 * sign-in implementation: this page gains no special authentication of its
 * own, because what makes somebody staff is checked on the server in
 * `/api/approvals` and not here.
 */
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface">
      <header className="border-b border-edge">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-4 px-4 py-3">
          <Link
            href="/"
            className="text-xs text-text-muted transition hover:text-text"
          >
            &larr; Assistant
          </Link>
          <span className="ml-auto">
            <AuthPanel />
          </span>
        </div>
      </header>
      <div className="mx-auto w-full max-w-3xl px-4 py-8 text-sm text-text">
        {children}
      </div>
    </div>
  );
}
