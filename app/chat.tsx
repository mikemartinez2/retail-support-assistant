"use client";

/**
 * The chat surface.
 *
 * The one unusual thing here is that the tool calls are on screen. Most chat
 * UIs hide them, and for a consumer product that is right. For this one it is
 * the product: the reason to trust the answer is that you can see the lookup
 * that produced it, and the reason a retailer's team believes the "it cannot
 * invent a price" claim is that they watched it fail to be invented.
 *
 * `useChat` owns the transport, the streaming and the message state. What is
 * written by hand is the rendering of the parts -- text, and one block per
 * tool call -- because that is the part that is specific to this demo.
 */
import { useChat } from "@ai-sdk/react";
import { useRef, useState } from "react";

/** Questions that exercise the cases the seed data was built around. */
const EXAMPLES = [
  "Do you have the Ridgeline trail runners in a 10 wide? I'm near Austin.",
  "How much is the Stormline rain shell in Denver?",
  "What does the rain shell cost? I'm in Austin.",
  "Order SO-558201, dana.reyes@example.com -- why was I charged more than it says now?",
  "Is the Summit 45L pack in stock in Seattle?",
];

export function Chat({ strategy }: { strategy: string }) {
  const { messages, sendMessage, status, error } = useChat();
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = status === "submitted" || status === "streaming";

  function ask(text: string) {
    if (!text.trim() || busy) return;
    void sendMessage({ text });
    setInput("");
    inputRef.current?.focus();
  }

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-5 py-10">
      <header className="flex flex-col gap-3 border-b border-zinc-200 pb-6 dark:border-zinc-800">
        <h1 className="text-xl font-semibold tracking-tight">
          Retail support assistant
        </h1>
        <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">
          Every price, stock count and order detail below is read from the
          retailer&rsquo;s own database at the moment it is asked for. The
          lookups are shown so you can check that. The assistant has no
          knowledge of this catalog outside those lookups, so a question the
          database cannot answer gets &ldquo;I can&rsquo;t confirm
          that&rdquo; rather than a plausible number.
        </p>
        <p className="font-mono text-xs text-zinc-500 dark:text-zinc-500">
          database credential: {strategy}
          {strategy === "env"
            ? " · demo path, see lib/credentials.ts for the Vault/OIDC design"
            : " · short-lived, issued per instance"}
        </p>
      </header>

      {messages.length === 0 && (
        <section className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Try one of these
          </p>
          {EXAMPLES.map((q) => (
            <button
              key={q}
              onClick={() => ask(q)}
              className="rounded-lg border border-zinc-200 px-3 py-2 text-left text-sm text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-900"
            >
              {q}
            </button>
          ))}
        </section>
      )}

      <div className="flex flex-1 flex-col gap-6">
        {messages.map((m) => (
          <article key={m.id} className="flex flex-col gap-3">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              {m.role === "user" ? "Customer" : "Assistant"}
            </p>
            {m.parts.map((part, i) => {
              if (part.type === "text") {
                return (
                  <p
                    key={i}
                    className="whitespace-pre-wrap text-[15px] leading-7 text-zinc-900 dark:text-zinc-100"
                  >
                    {part.text}
                  </p>
                );
              }
              // Every tool part is `tool-<name>`. Rendering them generically
              // means a tool added to lib/retail/tools.ts shows up here with
              // no change to this file.
              if (part.type.startsWith("tool-")) {
                return (
                  <ToolCall
                    key={i}
                    name={part.type.slice("tool-".length)}
                    part={part as ToolPart}
                  />
                );
              }
              return null;
            })}
          </article>
        ))}

        {busy && (
          <p className="text-sm text-zinc-500">
            {status === "submitted" ? "Looking it up…" : ""}
          </p>
        )}

        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {error.message}
          </p>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
        className="sticky bottom-0 flex gap-2 border-t border-zinc-200 bg-white py-4 dark:border-zinc-800 dark:bg-black"
      >
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about a product, stock, a price or an order…"
          className="flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-[15px] outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
        >
          Ask
        </button>
      </form>
    </div>
  );
}

/** The shape of a tool part, narrowed to what this view reads. */
type ToolPart = {
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

/**
 * One lookup, collapsed by default.
 *
 * The summary line is enough to follow along in a demo; the expanded body is
 * the raw result, which is what someone sceptical actually wants to see. No
 * prettifying of the payload -- the point is that it is the database's answer
 * and not a rendering of it.
 */
function ToolCall({ name, part }: { name: string; part: ToolPart }) {
  const done = part.state === "output-available";
  const failed = part.state === "output-error";

  return (
    <details className="rounded-lg border border-zinc-200 bg-zinc-50 text-sm dark:border-zinc-800 dark:bg-zinc-900/50">
      <summary className="cursor-pointer select-none px-3 py-2 font-mono text-xs text-zinc-600 dark:text-zinc-400">
        {failed ? "✗" : done ? "✓" : "⋯"} {name}
        {part.input ? `(${summarise(part.input)})` : "()"}
      </summary>
      <pre className="overflow-x-auto border-t border-zinc-200 px-3 py-2 font-mono text-[11px] leading-5 text-zinc-700 dark:border-zinc-800 dark:text-zinc-300">
        {failed
          ? part.errorText
          : done
            ? JSON.stringify(part.output, null, 2)
            : "running…"}
      </pre>
    </details>
  );
}

/** Tool arguments as a short `k: v` list for the summary line. */
function summarise(input: unknown): string {
  if (input === null || typeof input !== "object") return String(input);
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) return "";
  return entries.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
}
