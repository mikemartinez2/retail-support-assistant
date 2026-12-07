/**
 * Refund requests: the one thing in this application that a human has to
 * approve before it means anything.
 *
 * The split that matters is between asking and deciding. Asking is something
 * the assistant does on a customer's behalf, so it is reachable from a tool.
 * Deciding is something a member of staff does, so it is reachable only from
 * an authenticated route that the model has no way to call. Those two live in
 * the same file so the asymmetry is visible in one screen rather than
 * inferred from where the imports point.
 *
 * Nothing here moves money. See lib/auth/refunds.sql.
 */
import { randomUUID } from "node:crypto";
import { assistantStore } from "./auth/store.ts";

export type RefundStatus = "pending" | "approved" | "declined";

export interface RefundRequest {
  id: string;
  email: string;
  orderId: string;
  variantSku: string;
  productName: string;
  quantity: number;
  amountCents: number;
  reason: string;
  status: RefundStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

/* ---- who is allowed to decide ------------------------------------------ */

/**
 * Staff are an environment variable in this demo, and that is a stand-in
 * rather than a recommendation.
 *
 * A real deployment reads this from the retailer's existing identity
 * provider, because support staff already exist in their directory with
 * roles attached, and inventing a second place where "who is staff" is
 * defined is how the two drift apart. The shape of the check is what
 * matters here: it is a server-side test against the session's email, run
 * inside the route, and there is no client-supplied flag anywhere in it.
 */
export function staffEmails(): string[] {
  return (process.env.STAFF_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isStaff(email: string | null | undefined): boolean {
  if (!email) return false;
  const allowed = staffEmails();
  // An empty allow-list means nobody, not everybody. A misconfigured
  // deployment should fail closed and show an empty queue, rather than hand
  // the approval screen to the first customer who finds the URL.
  if (allowed.length === 0) return false;
  return allowed.includes(email.toLowerCase());
}

/* ---- reading ------------------------------------------------------------ */

type Row = {
  id: string;
  email: string;
  order_id: string;
  variant_sku: string;
  product_name: string;
  quantity: number;
  amount_cents: number;
  reason: string;
  status: RefundStatus;
  created_at: Date | string;
  decided_at: Date | string | null;
  decided_by: string | null;
  decision_note: string | null;
};

const iso = (v: Date | string | null): string | null =>
  v === null ? null : v instanceof Date ? v.toISOString() : String(v);

function toRequest(r: Row): RefundRequest {
  return {
    id: r.id,
    email: r.email,
    orderId: r.order_id,
    variantSku: r.variant_sku,
    productName: r.product_name,
    quantity: r.quantity,
    amountCents: r.amount_cents,
    reason: r.reason,
    status: r.status,
    createdAt: iso(r.created_at)!,
    decidedAt: iso(r.decided_at),
    decidedBy: r.decided_by,
    decisionNote: r.decision_note,
  };
}

const COLUMNS = `id, email, order_id, variant_sku, product_name, quantity,
                 amount_cents, reason, status, created_at, decided_at,
                 decided_by, decision_note`;

/** Everything one customer has asked for. Scoped by user id, never by email
 *  from a message. */
export async function listForUser(userId: string): Promise<RefundRequest[]> {
  const { rows } = await assistantStore().query<Row>(
    `select ${COLUMNS} from assistant.refund_requests
      where user_id = $1 order by created_at desc`,
    [userId],
  );
  return rows.map(toRequest);
}

/** The approver's queue. Oldest first: a request that has waited longest is
 *  the one about to become a phone call. */
export async function listPending(): Promise<RefundRequest[]> {
  const { rows } = await assistantStore().query<Row>(
    `select ${COLUMNS} from assistant.refund_requests
      where status = 'pending' order by created_at asc`,
  );
  return rows.map(toRequest);
}

export async function listDecided(limit = 20): Promise<RefundRequest[]> {
  const { rows } = await assistantStore().query<Row>(
    `select ${COLUMNS} from assistant.refund_requests
      where status <> 'pending' order by decided_at desc limit $1`,
    [limit],
  );
  return rows.map(toRequest);
}

/* ---- writing ------------------------------------------------------------ */

export interface NewRefundRequest {
  userId: string;
  email: string;
  orderId: string;
  variantSku: string;
  productName: string;
  quantity: number;
  /** Computed on the server from what the customer was charged. Never from
   *  the model and never from the customer's message. */
  amountCents: number;
  reason: string;
}

/**
 * Queue a request. Returns the existing one if this line already has a
 * pending request, so a customer asking twice does not put two refunds in
 * front of an approver for the same item.
 */
export async function createRequest(
  input: NewRefundRequest,
): Promise<{ request: RefundRequest; alreadyPending: boolean }> {
  const db = assistantStore();

  const existing = await db.query<Row>(
    `select ${COLUMNS} from assistant.refund_requests
      where order_id = $1 and variant_sku = $2 and status = 'pending'`,
    [input.orderId, input.variantSku],
  );
  if (existing.rows[0]) {
    return { request: toRequest(existing.rows[0]), alreadyPending: true };
  }

  const { rows } = await db.query<Row>(
    `insert into assistant.refund_requests
       (id, user_id, email, order_id, variant_sku, product_name, quantity,
        amount_cents, reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning ${COLUMNS}`,
    [
      randomUUID(),
      input.userId,
      input.email,
      input.orderId,
      input.variantSku,
      input.productName,
      input.quantity,
      input.amountCents,
      input.reason,
    ],
  );
  return { request: toRequest(rows[0]!), alreadyPending: false };
}

/**
 * Record a human decision.
 *
 * The `status = 'pending'` in the WHERE clause is the important part. Two
 * approvers opening the queue at the same time both see the row; only the
 * first UPDATE matches, and the second gets no row back and is told the
 * request was already decided. Without it the second write would silently
 * overwrite the first person's decision and the audit trail would name the
 * wrong approver.
 */
export async function decide(args: {
  id: string;
  status: Exclude<RefundStatus, "pending">;
  decidedBy: string;
  note?: string | null;
}): Promise<RefundRequest | null> {
  const { rows } = await assistantStore().query<Row>(
    `update assistant.refund_requests
        set status = $2, decided_at = now(), decided_by = $3,
            decision_note = $4
      where id = $1 and status = 'pending'
      returning ${COLUMNS}`,
    [args.id, args.status, args.decidedBy, args.note ?? null],
  );
  return rows[0] ? toRequest(rows[0]) : null;
}
