-- The assistant's own conversation store.
--
-- Lives in the `assistant` schema, next to Better Auth's tables and apart
-- from the retailer's system of record. See lib/auth/store.ts for why that
-- separation is the point rather than an inconvenience.
--
-- What is kept, and what is deliberately not:
--
--   * The text of the conversation, so a customer can come back to it and so
--     a support agent picking up the handover can read what was already said.
--   * The tool calls, as JSON, because "which lookups produced that answer"
--     is the audit trail. An assistant that quotes prices needs to be able to
--     show where a price came from six weeks later.
--   * NOT a copy of the rows themselves beyond what the message contains.
--     The retailer's data is read when it is needed and not warehoused here.
--
-- Messages belong to a conversation, conversations belong to a user, and the
-- foreign key is to Better Auth's `user` table, so a deleted account takes
-- its conversations with it.

create schema if not exists assistant;

create table if not exists assistant.conversations (
  id          text primary key,
  user_id     text not null references assistant."user"(id) on delete cascade,
  title       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists assistant.messages (
  id              text primary key,
  conversation_id text not null
                    references assistant.conversations(id) on delete cascade,
  role            text not null,          -- user | assistant
  -- The UIMessage parts array as the client holds it: text parts and tool
  -- parts together. Stored whole rather than split into columns because the
  -- shape belongs to the AI SDK and will change with it, and because
  -- replaying a conversation means handing these straight back.
  parts           jsonb not null,
  created_at      timestamptz not null default now()
);

create index if not exists idx_conversations_user
  on assistant.conversations(user_id, updated_at desc);
create index if not exists idx_messages_conversation
  on assistant.messages(conversation_id, created_at);
