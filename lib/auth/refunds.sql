-- Refund requests awaiting a human decision.
--
-- This table is the whole argument about what an AI assistant should be
-- allowed to do on its own, written as a schema.
--
-- WHY IT IS HERE AND NOT IN THE RETAILER'S DATABASE. A refund is a movement
-- of money in a system this application does not own and must not write to.
-- Every statement in lib/retail/queries.ts is a SELECT and the production
-- credential is read-only in the grant, so the assistant could not issue a
-- refund even if the model decided to. What it can do is prepare one: read
-- the order, work out what was actually charged, and put a row here for a
-- person to act on in the retailer's own systems.
--
-- So this is a queue of proposals, not a ledger. Nothing in it moves money.
-- Approving a row records that a human said yes; the refund itself is then
-- executed by that human in the retailer's order management system, which is
-- where it belongs and where it is already audited.
--
-- WHAT THE MODEL CANNOT REACH. There is no tool that updates `status`. The
-- model can insert a pending row through requestRefund and read back the
-- customer's own requests, and that is the end of its reach. Deciding
-- happens on an authenticated staff surface (app/approvals), never through
-- the conversation, so no amount of argument in the chat can approve
-- anything.
--
-- WHY THE AMOUNT IS A COLUMN. `amount_cents` is computed on the server from
-- order_items.unit_cents, which is what the customer was charged at the time
-- rather than what the item costs today. It is never taken from the model
-- and never taken from the customer's message. Storing it at request time
-- also means the approver sees the figure that was quoted to the customer,
-- not a figure that moved underneath them while the request sat in a queue.

create schema if not exists assistant;

create table if not exists assistant.refund_requests (
  id            text primary key,

  -- Who asked. The foreign key is to Better Auth's user table, so a deleted
  -- account takes its requests with it, and so a request cannot exist
  -- without an authenticated customer behind it.
  user_id       text not null references assistant."user"(id) on delete cascade,

  -- The customer's email as it was at request time, denormalised on purpose:
  -- the approver needs to see who they are approving for without joining
  -- back, and this is also what was matched against the retailer's order.
  email         text not null,

  -- The retailer's identifiers. Text rather than a foreign key, because
  -- these live in a different database that this application only reads.
  order_id      text not null,
  variant_sku   text not null,
  product_name  text not null,

  quantity      integer not null check (quantity > 0),
  amount_cents  integer not null check (amount_cents >= 0),

  reason        text not null,

  -- pending until a human decides. The check constraint is the last line of
  -- defence on a value that should only ever be set by the approval route.
  status        text not null default 'pending'
                  check (status in ('pending', 'approved', 'declined')),

  created_at    timestamptz not null default now(),

  -- Null until decided. decided_by is the staff member's email, so the
  -- audit trail answers "who approved this" without another lookup.
  decided_at    timestamptz,
  decided_by    text,
  decision_note text
);

-- One pending request per line of an order. A customer asking twice should
-- update their existing request rather than queue a second one, and an
-- approver should never see the same refund twice. Partial, so a declined
-- request does not block a later one after the customer calls back.
create unique index if not exists idx_refund_requests_one_pending
  on assistant.refund_requests(order_id, variant_sku)
  where status = 'pending';

create index if not exists idx_refund_requests_user
  on assistant.refund_requests(user_id, created_at desc);

-- The approver's queue: oldest pending first, because a refund request that
-- has been waiting longest is the one most likely to become a phone call.
create index if not exists idx_refund_requests_pending
  on assistant.refund_requests(created_at)
  where status = 'pending';
