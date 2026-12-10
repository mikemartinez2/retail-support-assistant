import { randomUUID } from "node:crypto";
import { assistantStore } from "./auth/store.ts";
import type { UIMessage } from "ai";

/**
 * Reading and writing conversations in the assistant's own store.
 *
 * Every function here takes a userId and filters on it. There is no function
 * that loads a conversation by id alone, because an id that is sufficient to
 * read a conversation is an id that can be guessed. Same reasoning as the
 * order tools: the ownership check belongs in the query, not in whichever
 * caller remembers to make it.
 *
 * What is stored is the UIMessage parts array as the client holds it, tool
 * calls included. Those tool calls are the audit trail -- "which lookups
 * produced that answer" is a question a retailer will ask about a
 * conversation weeks later, and the answer has to have been written down at
 * the time.
 */

export interface ConversationSummary {
  id: string;
  title: string | null;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  parts: UIMessage["parts"];
}

/** The signed-in customer's conversations, most recently used first. */
export async function listConversations(
  userId: string,
): Promise<ConversationSummary[]> {
  const { rows } = await assistantStore().query<{
    id: string;
    title: string | null;
    updated_at: Date;
  }>(
    `select id, title, updated_at
       from assistant.conversations
      where user_id = $1
      order by updated_at desc
      limit 50`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    updatedAt: r.updated_at.toISOString(),
  }));
}

/**
 * One conversation's messages, or an empty array.
 *
 * Note the join back to user_id: a conversation belonging to someone else
 * returns nothing rather than returning its messages. Passing a valid id you
 * do not own is indistinguishable from passing one that does not exist.
 *
 * Ordered by the stored ordinal, not by created_at. See the column's comment
 * in lib/auth/conversations.sql for why created_at cannot order a turn.
 */
export async function loadConversation(
  userId: string,
  conversationId: string,
): Promise<StoredMessage[]> {
  const { rows } = await assistantStore().query<{
    id: string;
    role: "user" | "assistant";
    parts: UIMessage["parts"];
  }>(
    `select m.id, m.role, m.parts
       from assistant.messages m
       join assistant.conversations c on c.id = m.conversation_id
      where m.conversation_id = $1 and c.user_id = $2
      order by m.ordinal, m.created_at`,
    [conversationId, userId],
  );
  return rows;
}

/**
 * Writes a finished turn: the conversation row if it is new, then any
 * messages not already stored.
 *
 * Called once the stream has ended, so a half-generated answer is not
 * persisted. The trade-off is that a customer who closes the tab mid-answer
 * loses that answer, which is the right way round: a stored conversation
 * that ends in a truncated sentence looks like a bug in the retailer's
 * product.
 *
 * Idempotent on message id, so a retried request does not duplicate a turn.
 */
export async function saveTurn(
  userId: string,
  conversationId: string,
  messages: readonly UIMessage[],
): Promise<void> {
  const db = assistantStore();
  const client = await db.connect();
  try {
    await client.query("begin");

    // The title is the first thing the customer said, trimmed. Good enough
    // to tell conversations apart in a list, and it costs no model call.
    const firstUserText = messages
      .find((m) => m.role === "user")
      ?.parts.find((p) => p.type === "text");
    const title =
      firstUserText && "text" in firstUserText
        ? firstUserText.text.slice(0, 80)
        : null;

    await client.query(
      `insert into assistant.conversations (id, user_id, title)
            values ($1, $2, $3)
       on conflict (id) do update set updated_at = now()`,
      [conversationId, userId, title],
    );

    // The ordinal counts the messages actually stored, so a message of some
    // other role being skipped does not leave a hole. This runs over the
    // whole conversation on every turn, which is what makes the ordinals
    // consistent with each other rather than only within one turn.
    let ordinal = 0;
    for (const message of messages) {
      if (message.role !== "user" && message.role !== "assistant") continue;

      // An id is what keeps one turn's answer out of another conversation's
      // row, because the insert below upserts on it. A message that arrives
      // without one is a bug upstream, and writing it anyway is how a row
      // ends up holding an answer from a thread it does not belong to. The
      // whole turn fails instead; the route logs it and the customer still
      // reads the answer they are already being shown.
      if (!message.id) {
        throw new Error(
          `A ${message.role} message arrived with no id, so it cannot be ` +
            "stored without risking another conversation's row. See " +
            "generateMessageId in app/api/chat/route.ts.",
        );
      }
      await client.query(
        `insert into assistant.messages (id, conversation_id, role, parts, ordinal)
              values ($1, $2, $3, $4, $5)
         on conflict (id) do update
            set parts   = excluded.parts,
                ordinal = excluded.ordinal`,
        [
          message.id,
          conversationId,
          message.role,
          JSON.stringify(message.parts),
          ordinal,
        ],
      );
      ordinal++;
    }

    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Settles which conversation this turn belongs to.
 *
 * The client names new conversations, so the three cases are:
 *
 *   * the id exists and is theirs     -> continue it
 *   * the id does not exist anywhere  -> accept it, this is a new one
 *   * the id exists and is somebody else's -> ignore it, give them a new one
 *
 * The third case is the one with teeth. Guessing another customer's
 * conversation id gets a new empty conversation rather than an error, so
 * there is nothing to learn from the response, and nothing of theirs is
 * written into it.
 */
export async function conversationIdFor(
  userId: string,
  requested: string | undefined,
): Promise<string> {
  if (!requested || !isUuid(requested)) return randomUUID();

  const { rows } = await assistantStore().query<{ user_id: string }>(
    `select user_id from assistant.conversations where id = $1`,
    [requested],
  );

  if (rows.length === 0) return requested;
  return rows[0]!.user_id === userId ? requested : randomUUID();
}

/**
 * Shape check before the id reaches a query as a text value.
 *
 * Not an injection defence: the value is already parameterised. It stops a
 * caller filling the table with rows keyed by arbitrary strings, which is
 * the sort of thing that is harmless right up until the ids are in a URL.
 */
function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
