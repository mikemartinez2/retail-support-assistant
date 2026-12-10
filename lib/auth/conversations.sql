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
  -- The check is the last line of defence on a value that only ever arrives
  -- from outside. The AI SDK gives a response message an id of "" when no
  -- generateMessageId is supplied, and because this is the primary key every
  -- such answer upserted onto one shared row and took that row's
  -- conversation_id with it. See the comment in app/api/chat/route.ts.
  id              text primary key check (id <> ''),
  conversation_id text not null
                    references assistant.conversations(id) on delete cascade,
  role            text not null,          -- user | assistant
  -- The UIMessage parts array as the client holds it: text parts and tool
  -- parts together. Stored whole rather than split into columns because the
  -- shape belongs to the AI SDK and will change with it, and because
  -- replaying a conversation means handing these straight back.
  parts           jsonb not null,
  -- Position in the conversation, written from the client's array index.
  --
  -- created_at cannot do this job. Every message of one turn is inserted in a
  -- single transaction, and Postgres now() is transaction start time, so they
  -- all carry an identical timestamp and `order by created_at` has no tiebreak
  -- left. A reloaded conversation could come back with an answer above the
  -- question that produced it. For this demo that is worse than cosmetic: the
  -- provenance strip would sit under the wrong question, and the strip is the
  -- whole argument.
  ordinal         integer not null default 0,
  created_at      timestamptz not null default now()
);

-- For databases created before `ordinal` existed.
--
-- Adding the column is not enough on its own: every row already there would
-- sort as 0. They are numbered once, in the order that was in effect when
-- they were written, which is the best that data can be given. The guard
-- makes this a no-op on every later run, so it cannot renumber rows that
-- already carry a real ordinal.
-- The empty-id rows written before the check existed. Each one holds an
-- answer that was generated in some other conversation, so there is nothing
-- here worth keeping and the constraint cannot be added while they remain.
delete from assistant.messages where id = '';

alter table assistant.messages drop constraint if exists messages_id_not_empty;
alter table assistant.messages
  add constraint messages_id_not_empty check (id <> '');

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'assistant'
       and table_name   = 'messages'
       and column_name  = 'ordinal'
  ) then
    alter table assistant.messages add column ordinal integer not null default 0;

    update assistant.messages m
       set ordinal = numbered.n
      from (
        select id,
               row_number() over (
                 partition by conversation_id order by created_at, id
               ) - 1 as n
          from assistant.messages
      ) numbered
     where numbered.id = m.id;
  end if;
end $$;

create index if not exists idx_conversations_user
  on assistant.conversations(user_id, updated_at desc);
-- The old index was on (conversation_id, created_at), which is no longer the
-- order anything is read in.
drop index if exists assistant.idx_messages_conversation;
create index if not exists idx_messages_order
  on assistant.messages(conversation_id, ordinal);
