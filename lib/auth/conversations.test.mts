/**
 * The conversation store's ordering, against a real Postgres.
 *
 *   npm run test:conversations
 *
 * This exists because of a bug that reached the deployed demo. Every message
 * of a turn is written inside one transaction, and Postgres now() returns
 * transaction start time, so each row carried an identical created_at. The
 * read ordered by created_at, which left the planner to break the tie: a
 * reloaded conversation came back with an answer sitting above the question
 * that produced it, and the provenance strip under the wrong question.
 *
 * The first test below is the one that would have caught it. It writes a turn
 * the way saveTurn does, in a single transaction, and asserts both that the
 * timestamps really are identical and that the read order is still right.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const conversationsSql = await readFile(
  new URL("conversations.sql", import.meta.url),
  "utf8",
);

let failed = 0;
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(`      ${(err as Error).message.split("\n")[0]}`);
  }
}

/**
 * Better Auth owns the real `user` table and creates it through its own
 * migration. Only the column the foreign key points at matters here, so this
 * stands in for it rather than pulling Better Auth into a schema test.
 */
async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create schema if not exists assistant;
    create table assistant."user" (id text primary key);
    insert into assistant."user" (id) values ('u-dana');
  `);
  return db;
}

/** Writes messages the way saveTurn does: one transaction, ordinal per row. */
async function saveTurn(db: PGlite, convo: string, roles: string[]) {
  await db.exec("begin");
  await db.query(
    `insert into assistant.conversations (id, user_id, title)
          values ($1, 'u-dana', 'test')
     on conflict (id) do update set updated_at = now()`,
    [convo],
  );
  let ordinal = 0;
  for (const role of roles) {
    await db.query(
      `insert into assistant.messages (id, conversation_id, role, parts, ordinal)
            values ($1, $2, $3, $4, $5)
       on conflict (id) do update
          set parts = excluded.parts, ordinal = excluded.ordinal`,
      [`${convo}-m${ordinal}`, convo, role, JSON.stringify([]), ordinal],
    );
    ordinal++;
  }
  await db.exec("commit");
}

const readBack = async (db: PGlite, convo: string) =>
  (
    await db.query<{ id: string; role: string }>(
      `select m.id, m.role
         from assistant.messages m
         join assistant.conversations c on c.id = m.conversation_id
        where m.conversation_id = $1 and c.user_id = 'u-dana'
        order by m.ordinal, m.created_at`,
      [convo],
    )
  ).rows;

/* ---- the bug that reached production ----------------------------------- */

await check("a turn written in one transaction reads back in order", async () => {
  const db = await freshDb();
  await db.exec(conversationsSql);
  await saveTurn(db, "c-1", ["user", "assistant", "user", "assistant"]);

  const stamps = (
    await db.query<{ created_at: Date }>(
      `select created_at from assistant.messages where conversation_id = 'c-1'`,
    )
  ).rows.map((r) => new Date(r.created_at).getTime());
  // The premise of the bug: now() is transaction start time, so these are the
  // same instant. If this assertion ever fails the ordinal is still correct,
  // but the reason it exists has changed and this comment is stale.
  assert.equal(new Set(stamps).size, 1, "expected one shared timestamp");

  assert.deepEqual(
    (await readBack(db, "c-1")).map((m) => m.role),
    ["user", "assistant", "user", "assistant"],
  );
});

await check("a later turn does not reorder the turns before it", async () => {
  const db = await freshDb();
  await db.exec(conversationsSql);
  await saveTurn(db, "c-2", ["user", "assistant"]);
  // saveTurn is handed the whole conversation each time, so the second call
  // re-upserts the first turn's rows. Their ordinals must survive that.
  await saveTurn(db, "c-2", ["user", "assistant", "user", "assistant"]);

  const back = await readBack(db, "c-2");
  assert.deepEqual(
    back.map((m) => m.id),
    ["c-2-m0", "c-2-m1", "c-2-m2", "c-2-m3"],
  );
});

/* ---- an id that is not an id -------------------------------------------- */

await check("a message with an empty id cannot be stored at all", async () => {
  const db = await freshDb();
  await db.exec(conversationsSql);
  await db.query(
    `insert into assistant.conversations (id, user_id) values ('c-5', 'u-dana')`,
  );
  // This is what the AI SDK wrote before generateMessageId was supplied. The
  // id is the conflict target, so one such row would collect every answer the
  // server produced and keep its own conversation_id while doing it.
  await assert.rejects(
    db.query(
      `insert into assistant.messages (id, conversation_id, role, parts, ordinal)
            values ('', 'c-5', 'assistant', '[]', 0)`,
    ),
    /messages_id_not_empty|check constraint/i,
  );
});

await check("the migration clears empty-id rows that predate the check", async () => {
  const db = await freshDb();
  await db.exec(`
    create table assistant.conversations (
      id text primary key,
      user_id text not null references assistant."user"(id) on delete cascade,
      title text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table assistant.messages (
      id text primary key,
      conversation_id text not null
        references assistant.conversations(id) on delete cascade,
      role text not null,
      parts jsonb not null,
      created_at timestamptz not null default now()
    );
    insert into assistant.conversations (id, user_id) values ('c-6', 'u-dana');
    insert into assistant.messages (id, conversation_id, role, parts)
      values ('c-6-m0', 'c-6', 'user', '[]'),
             ('', 'c-6', 'assistant', '[]');
  `);

  await db.exec(conversationsSql);

  assert.deepEqual(
    (
      await db.query<{ id: string }>(
        `select id from assistant.messages order by id`,
      )
    ).rows,
    [{ id: "c-6-m0" }],
    "the empty-id row should be gone and the real one kept",
  );
});

/* ---- the migration for databases that predate the column --------------- */

await check("an existing table gains the column and its rows are numbered", async () => {
  const db = await freshDb();
  // The table as it was before `ordinal` existed, with a turn already in it.
  await db.exec(`
    create table assistant.conversations (
      id text primary key,
      user_id text not null references assistant."user"(id) on delete cascade,
      title text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table assistant.messages (
      id text primary key,
      conversation_id text not null
        references assistant.conversations(id) on delete cascade,
      role text not null,
      parts jsonb not null,
      created_at timestamptz not null default now()
    );
    create index idx_messages_conversation
      on assistant.messages(conversation_id, created_at);
    insert into assistant.conversations (id, user_id) values ('c-3', 'u-dana');
    insert into assistant.messages (id, conversation_id, role, parts, created_at)
      values ('c-3-m0', 'c-3', 'user', '[]', '2026-12-01T10:00:00Z'),
             ('c-3-m1', 'c-3', 'assistant', '[]', '2026-12-01T10:00:01Z');
  `);

  await db.exec(conversationsSql);

  assert.deepEqual(
    (
      await db.query<{ id: string; ordinal: number }>(
        `select id, ordinal from assistant.messages
          where conversation_id = 'c-3' order by ordinal`,
      )
    ).rows,
    [
      { id: "c-3-m0", ordinal: 0 },
      { id: "c-3-m1", ordinal: 1 },
    ],
  );
});

await check("running the schema twice does not renumber real ordinals", async () => {
  const db = await freshDb();
  await db.exec(conversationsSql);
  await saveTurn(db, "c-4", ["user", "assistant", "user"]);
  // The guard has to hold here. A second unguarded backfill would renumber by
  // created_at, and every row of a turn shares one timestamp.
  await db.exec(conversationsSql);

  assert.deepEqual(
    (await readBack(db, "c-4")).map((m) => m.id),
    ["c-4-m0", "c-4-m1", "c-4-m2"],
  );
});

if (failed > 0) {
  console.error(`\n${failed} failing`);
  process.exit(1);
}
console.log("\nall passing");
