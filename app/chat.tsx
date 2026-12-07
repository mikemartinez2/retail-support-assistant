"use client";

/**
 * The assistant.
 *
 * Laid out as a product rather than a demo harness: a conversation column
 * with its history beside it on a wide screen and stacked on a narrow one.
 * The one thing it does differently from any other chat interface is show
 * where each answer came from, because that is the claim being made.
 *
 * No component library. Everything here is Tailwind on plain elements, which
 * is more code than importing a kit and the right trade for a submission I
 * have to be able to explain line by line.
 */
import { useChat } from "@ai-sdk/react";
import { Streamdown } from "streamdown";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/auth/client.ts";
import { describeToolCall } from "@/lib/tool-labels.ts";
import { AuthPanel } from "./auth-panel.tsx";
import { Provenance, type ToolCallPart } from "./provenance.tsx";

/**
 * Grouped so the empty state teaches the shape of the thing rather than
 * listing six sentences. Each one exercises a case the seed data was built
 * to make real.
 */
const EXAMPLES = [
  {
    heading: "Stock, by store",
    questions: [
      "Do you have the Ridgeline trail runners in a 10 wide? I'm near Austin.",
      "Is the Summit 45L pack in stock in Seattle?",
    ],
  },
  {
    heading: "Prices, by region and date",
    questions: [
      "What does the Stormline rain shell cost? I'm in Austin.",
      "How much is the rain shell in Denver?",
    ],
  },
  {
    heading: "Orders, once you are signed in",
    questions: [
      "Where is my order?",
      "Why was I charged more for the rain shell than it says now?",
    ],
  },
];

export function Chat({ strategy }: { strategy: string }) {
  const { data: session, isPending: sessionLoading } = useSession();
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  /**
   * The client names new conversations, and does it in the event handler.
   *
   * Two earlier spellings were worse. `useState(() => crypto.randomUUID())`
   * breaks `next build`: prerendering calls the initialiser and Next rejects
   * an unstable value in a Client Component, because the HTML it produced
   * would not match hydration. Holding it in a ref read by the transport's
   * `body` callback builds fine but trips the refs lint rule, which cannot
   * see that the callback runs at request time rather than during render.
   *
   * Minting it inside `ask` avoids both. Nothing random happens while
   * rendering, nothing is read from a ref, and the value goes out with the
   * request that needs it. `activeId` is ordinary state, used to highlight
   * the current conversation.
   *
   * The server still decides whether to honour the id: one belonging to
   * another customer is replaced server-side, so naming one is not a way to
   * reach it.
   */
  const [activeId, setActiveId] = useState<string | null>(null);

  /* ---- past conversations ---------------------------------------------- */

  const [history, setHistory] = useState<
    { id: string; title: string | null; updatedAt: string }[]
  >([]);

  /**
   * No signed-in check here on purpose. The endpoint answers an anonymous
   * request with an empty list, so one code path covers signing in and
   * signing out, and nothing sets state synchronously on the way.
   */
  const refreshHistory = useCallback(() => {
    fetch("/api/conversations")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { conversations: typeof history } | null) => {
        if (body) setHistory(body.conversations);
      })
      .catch(() => {
        // A failed history fetch leaves the list as it was. The conversation
        // is unaffected, so there is nothing worth telling the customer.
      });
  }, []);

  const signedInAs = session?.user.id ?? null;
  useEffect(refreshHistory, [refreshHistory, signedInAs]);


  /* ---- the conversation ------------------------------------------------- */

  // refreshHistory is passed straight in rather than through a ref. useChat
  // keeps the options from its first render, which would be a bug for a
  // callback closing over changing state, but this one has no dependencies
  // and is the same function for the life of the component.
  const { messages, setMessages, sendMessage, status, error, stop } = useChat({
    onFinish: refreshHistory,
  });
  const busy = status === "submitted" || status === "streaming";

  /**
   * Signing in or out starts a new conversation.
   *
   * Two reasons, and the second one is why this is not just tidiness. The
   * visible one is that a customer who asks about an order, is told to sign
   * in, signs in and asks again was getting the same refusal back: the
   * earlier "nobody is signed in" turns were still in the thread and the
   * model answered from them instead of calling the tool again. The server
   * had the new session the whole time.
   *
   * The one that matters more: on a shared machine, signing out has to take
   * the previous customer's conversation off the screen. A thread that
   * survives a change of identity is a thread that belongs to two people.
   *
   * Guarded on the first settled value, because `useSession` reports pending
   * before it reports nobody, and treating that first transition as a change
   * would wipe a resumed conversation on every page load.
   */
  const lastIdentity = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (sessionLoading) return;
    if (lastIdentity.current === undefined) {
      lastIdentity.current = signedInAs;
      return;
    }
    if (lastIdentity.current === signedInAs) return;
    lastIdentity.current = signedInAs;
    setMessages([]);
    setActiveId(null);
    setInput("");
  }, [signedInAs, sessionLoading, setMessages]);

  // Follow the answer as it streams. `endRef` rather than measuring the
  // container, so this stays a short effect. Guarded on there being a
  // conversation at all: without the guard it fires once on mount and scrolls
  // the empty state out from under the header, which looks like a rendering
  // fault on a narrow screen.
  useEffect(() => {
    if (messages.length === 0) return;
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, status]);

  async function resume(id: string) {
    const res = await fetch(`/api/conversations/${id}`);
    if (!res.ok) return;
    const body = (await res.json()) as { messages: typeof messages };
    setActiveId(id);
    setMessages(body.messages);
  }

  function startNew() {
    setActiveId(null);
    setMessages([]);
    inputRef.current?.focus();
  }

  function ask(text: string) {
    if (!text.trim() || busy) return;

    // A conversation that has not been named yet gets its name here, and the
    // same value goes out with this request and into the highlight state.
    const id = activeId ?? globalThis.crypto.randomUUID();
    if (id !== activeId) setActiveId(id);

    void sendMessage({ text }, { body: { conversationId: id } });
    setInput("");
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <Header strategy={strategy} />

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 lg:flex-row lg:gap-8 lg:px-6">
        {session && (
          <HistoryList
            history={history}
            activeId={activeId}
            onResume={(id) => void resume(id)}
            onNew={startNew}
          />
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          {messages.length === 0 ? (
            <EmptyState signedIn={!!session} onAsk={ask} />
          ) : (
            // One polite live region for the whole thread rather than one
            // per message: a reader announces the answer as it streams
            // without re-announcing every earlier turn.
            <ol aria-live="polite" className="flex flex-col gap-6">
              {messages.map((m) => (
                <Message key={m.id} role={m.role} parts={m.parts} />
              ))}
            </ol>
          )}

          {busy && <Working status={status} messages={messages} />}

          {error && (
            <p
              role="alert"
              className="mt-4 rounded-card border border-edge bg-danger-subtle px-3 py-2 text-sm text-danger"
            >
              {error.message}
            </p>
          )}

          <div ref={endRef} />

          <Composer
            value={input}
            onChange={setInput}
            onSubmit={() => ask(input)}
            onStop={stop}
            busy={busy}
            inputRef={inputRef}
          />
        </main>
      </div>
    </div>
  );
}

/* ---- header ------------------------------------------------------------- */

function Header({ strategy }: { strategy: string }) {
  return (
    <header className="sticky top-0 z-10 border-b border-edge bg-surface/90 backdrop-blur">
      <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 py-3 lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <Mark />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight">
              Ridgeline Outfitters
            </h1>
            <p className="truncate text-[11px] text-text-muted">
              Support assistant
            </p>
          </div>
        </div>

        <div className="ml-auto flex items-center gap-3">
          <CredentialBadge strategy={strategy} />
          <AuthPanel />
        </div>
      </div>
    </header>
  );
}

/**
 * Which credential path produced the database connection.
 *
 * On screen because it is the architecture, and because a demo that claims a
 * credential story should say which one it is actually running. Saying "demo
 * path" where that is the truth is worth more than a badge that always reads
 * green.
 */
function CredentialBadge({ strategy }: { strategy: string }) {
  const demo = strategy === "env";
  return (
    <span
      title={
        demo
          ? "This deployment reads a connection string from its environment. The production design issues short-lived credentials through Vault. See lib/credentials.ts."
          : "Short-lived credentials, issued per workload."
      }
      className="hidden items-center gap-1.5 rounded-sm border border-edge px-2 py-1 font-mono text-[10px] text-text-muted sm:flex"
    >
      <span
        aria-hidden
        className={`h-1.5 w-1.5 rounded-full ${
          demo ? "bg-text-subtle" : "bg-accent"
        }`}
      />
      credential: {strategy}
    </span>
  );
}

function Mark() {
  return (
    <span
      aria-hidden
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-card bg-accent text-accent-text"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path
          d="M1.5 11.5L5.5 5l3 4 2-2.5 4 5z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

/* ---- history ------------------------------------------------------------ */

function HistoryList({
  history,
  activeId,
  onResume,
  onNew,
}: {
  history: { id: string; title: string | null; updatedAt: string }[];
  activeId: string | null;
  onResume: (id: string) => void;
  onNew: () => void;
}) {
  return (
    // With nothing in it the list is a heading over empty space, so on a
    // narrow screen it is not shown at all until there is a conversation to
    // go back to. "New" is redundant while the only conversation is this one.
    <aside
      className={`lg:w-60 lg:shrink-0 ${
        history.length === 0 ? "hidden lg:block" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2 lg:mb-2">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-text-subtle">
          Conversations
        </h2>
        <button
          onClick={onNew}
          className="rounded-sm border border-edge px-2 py-1 text-[11px] text-text-muted transition hover:border-edge-strong hover:text-text"
        >
          New
        </button>
      </div>

      {history.length === 0 ? (
        <p className="mt-2 hidden text-xs text-text-subtle lg:block">
          Nothing yet. What you ask while signed in is kept here.
        </p>
      ) : (
        <ul className="mt-2 flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {history.map((c) => (
            <li key={c.id} className="shrink-0 lg:shrink">
              <button
                onClick={() => onResume(c.id)}
                aria-current={c.id === activeId ? "true" : undefined}
                className={`w-full max-w-[16rem] truncate rounded-sm border px-2.5 py-1.5 text-left text-xs transition lg:max-w-none ${
                  c.id === activeId
                    ? "border-accent-border bg-accent-subtle text-text"
                    : "border-edge text-text-muted hover:border-edge-strong hover:text-text"
                }`}
              >
                {c.title ?? "Untitled"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

/* ---- empty state -------------------------------------------------------- */

function EmptyState({
  signedIn,
  onAsk,
}: {
  signedIn: boolean;
  onAsk: (q: string) => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold tracking-tight">
          Ask about stock, prices or an order
        </h2>
        <p className="max-w-xl text-sm leading-6 text-text-muted">
          Every figure in an answer is read from the retailer&rsquo;s own
          database at the moment it is asked for, and each answer shows the
          lookups behind it. The assistant knows nothing about this catalogue
          beyond those lookups, so a question the data cannot answer gets
          &ldquo;I can&rsquo;t confirm that&rdquo; rather than a plausible
          number.
        </p>
        {!signedIn && (
          <p className="max-w-xl text-sm leading-6 text-text-muted">
            Order questions need you to be signed in, because the assistant
            takes whose orders to read from your session and not from anything
            it is told in the conversation. There is no way to ask it about
            someone else&rsquo;s order.
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {EXAMPLES.map((group) => (
          <section key={group.heading} className="flex flex-col gap-2">
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-text-subtle">
              {group.heading}
            </h3>
            {group.questions.map((q) => (
              <button
                key={q}
                onClick={() => onAsk(q)}
                className="rounded-card border border-edge bg-surface-sunken px-3 py-2.5 text-left text-[13px] leading-5 text-text-muted transition hover:border-edge-strong hover:text-text"
              >
                {q}
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

/* ---- messages ----------------------------------------------------------- */

type Part = { type: string } & Record<string, unknown>;

function Message({ role, parts }: { role: string; parts: readonly unknown[] }) {
  const typed = parts as Part[];

  if (role === "user") {
    const text = typed
      .filter((p) => p.type === "text")
      .map((p) => String(p.text ?? ""))
      .join("");
    return (
      <li className="flex justify-end">
        <p className="max-w-[85%] rounded-card bg-accent px-3.5 py-2.5 text-[15px] leading-6 text-accent-text">
          {text}
        </p>
      </li>
    );
  }

  // Tool calls are collected and rendered once, above the prose. Interleaving
  // them the way they arrive reads as a machine thinking out loud; grouping
  // them reads as an answer with its sources.
  const calls = typed
    .filter((p) => p.type.startsWith("tool-"))
    .map((p) => ({
      name: p.type.slice("tool-".length),
      part: p as unknown as ToolCallPart,
    }));

  const text = typed
    .filter((p) => p.type === "text")
    .map((p) => String(p.text ?? ""))
    .join("");

  return (
    <li className="flex flex-col gap-3">
      {calls.length > 0 && <Provenance calls={calls} />}
      {text && (
        /*
          Streamdown rather than printing the raw string. The model answers
          in markdown, and a half-finished answer mid-stream contains
          unterminated markdown -- an open list, a bold that has not closed
          yet. Printing it plain showed customers literal asterisks, and a
          plain markdown renderer flickers as the syntax completes.
          Streamdown is Vercel's own renderer for exactly this, so the answer
          reads as prose from the first token.
        */
        <div className="prose-answer text-[15px] leading-7 text-text">
          <Streamdown>{text}</Streamdown>
        </div>
      )}
    </li>
  );
}

/**
 * What is happening right now.
 *
 * Reads the in-flight tool call and says which lookup is running, because
 * "Checking stock" while it checks stock is informative and a spinner is
 * not. Falls back to three dots before the first tool call exists.
 */
function Working({
  status,
  messages,
}: {
  status: string;
  messages: readonly { role: string; parts: readonly unknown[] }[];
}) {
  const last = messages[messages.length - 1];
  const running =
    last?.role === "assistant"
      ? (last.parts as Part[])
          .filter(
            (p) =>
              p.type.startsWith("tool-") && p.state !== "output-available",
          )
          .at(-1)
      : undefined;

  const label = running
    ? describeToolCall(running.type.slice("tool-".length), running.input)
        .running
    : status === "submitted"
      ? "Thinking"
      : null;

  return (
    // role="status" so a screen reader is told which lookup is running
    // without the announcement interrupting whatever is being read.
    <p
      role="status"
      className="mt-4 flex items-center gap-2 text-xs text-text-muted"
    >
      <span aria-hidden className="flex gap-0.5">
        <span className="dot-1">&bull;</span>
        <span className="dot-2">&bull;</span>
        <span className="dot-3">&bull;</span>
      </span>
      {label && <span>{label}</span>}
    </p>
  );
}

/* ---- composer ----------------------------------------------------------- */

function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  busy,
  inputRef,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  busy: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      // mt-auto so a short conversation leaves the composer at the bottom of
      // the viewport rather than floating under the examples, and sticky so
      // a long one keeps it in reach.
      className="sticky bottom-0 mt-auto bg-surface pt-6 pb-4"
    >
      <div className="flex items-end gap-2 rounded-card border border-edge bg-surface-raised p-2 transition focus-within:border-edge-strong">
        <label htmlFor="question" className="sr-only">
          Your question
        </label>
        <textarea
          id="question"
          ref={inputRef}
          value={value}
          rows={1}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends, shift+enter adds a line. Standard for a chat
            // composer, and worth the two lines because the alternative
            // surprises people.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSubmit();
            }
          }}
          placeholder="Ask about a product, stock, a price or an order"
          className="max-h-32 min-h-9 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[15px] text-text placeholder:text-text-subtle focus:outline-none"
        />
        {busy ? (
          <button
            type="button"
            onClick={onStop}
            className="shrink-0 rounded-sm border border-edge px-3 py-2 text-xs font-medium text-text-muted transition hover:border-edge-strong hover:text-text"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={!value.trim()}
            className="shrink-0 rounded-sm bg-accent px-3.5 py-2 text-xs font-medium text-accent-text transition hover:opacity-90 disabled:opacity-40"
          >
            Ask
          </button>
        )}
      </div>
    </form>
  );
}
