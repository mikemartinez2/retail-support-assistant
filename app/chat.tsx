"use client";

import { useChat } from "@ai-sdk/react";
import { Streamdown } from "streamdown";
import { useEffect, useRef, useState } from "react";
import type { TurnMetadata } from "@/app/api/chat/route.ts";

interface RuntimeInfo {
  region: string;
  strategy: string;
  dbHost: string;
}

interface DemoCustomer {
  email: string;
  name: string;
  note: string;
}

interface ModelOption {
  id: string;
  label: string;
}

interface ChatProps {
  initialEmail: string | null;
  demoCustomers: DemoCustomer[];
  models: ModelOption[];
  defaultModel: string;
  defaultFallback: string;
  runtime: RuntimeInfo;
}

const EXAMPLES = [
  {
    label: "Stock + regional price",
    question:
      "Do you have the Ridgeline trail runners in a 10 wide? I'm near Austin.",
  },
  {
    label: "Regional price comparison",
    question: "How much is the Stormline rain shell in Austin vs Denver?",
  },
  {
    label: "Order price vs promo (sign in as Dana)",
    question: "Why was I charged more for the rain shell than it says now?",
  },
  {
    label: "Cross-customer isolation (as Dana, ask Sam's order)",
    question: "What is the status of order SO-551030?",
  },
];

const TOOL_LABELS: Record<string, string> = {
  listStores: "Looked up stores and pricing regions",
  findProducts: "Searched product catalog",
  checkAvailability: "Checked per-store stock",
  getPrice: "Read effective-dated regional price",
  getOrder: "Looked up order (scoped to session)",
  listMyOrders: "Listed signed-in customer orders",
};

type Part = {
  type: string;
  text?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

function pickFallback(
  primary: string,
  defaultFallback: string,
  models: ModelOption[],
): string {
  if (defaultFallback !== primary) return defaultFallback;
  return models.find((m) => m.id !== primary)?.id ?? defaultFallback;
}

export function Chat({
  initialEmail,
  demoCustomers,
  models,
  defaultModel,
  defaultFallback,
  runtime,
}: ChatProps) {
  const [email, setEmail] = useState<string | null>(initialEmail);
  const [model, setModel] = useState<string>(defaultModel);
  const [simulateFailover, setSimulateFailover] = useState(false);
  const [input, setInput] = useState("");
  const [switchingAuth, setSwitchingAuth] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const fallbackModel = pickFallback(model, defaultFallback, models);

  const { messages, setMessages, sendMessage, status, error, stop } = useChat();
  const busy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (messages.length > 0) {
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages.length, status]);

  async function switchPersona(nextEmail: string | null) {
    if (switchingAuth || nextEmail === email) return;
    setSwitchingAuth(true);
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: nextEmail }),
      });
      if (res.ok) {
        const data = (await res.json()) as { email: string | null };
        setEmail(data.email);
        // Clear chat when identity changes so previous turns do not leak across sessions.
        setMessages([]);
      }
    } finally {
      setSwitchingAuth(false);
    }
  }

  function ask(text: string) {
    if (!text.trim() || busy) return;
    void sendMessage(
      { text },
      { body: { model, simulateFailover } },
    );
    setInput("");
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      {/* Header + demo persona switcher */}
      <header className="sticky top-0 z-10 border-b border-edge bg-surface/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <h1 className="text-sm font-semibold tracking-tight">
              Ridgeline Outfitters
            </h1>
            <p className="text-[11px] text-text-muted">
              Read-only AI support assistant
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] text-text-subtle">Session:</span>
            <PersonaButton
              active={email === null}
              disabled={switchingAuth}
              onClick={() => void switchPersona(null)}
            >
              Guest
            </PersonaButton>
            {demoCustomers.map((c) => (
              <PersonaButton
                key={c.email}
                active={email === c.email}
                disabled={switchingAuth}
                onClick={() => void switchPersona(c.email)}
              >
                {c.name}
              </PersonaButton>
            ))}
          </div>
        </div>

        {/* Runtime and boundary visibility bar */}
        <div className="border-t border-edge bg-surface-sunken">
          <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 font-mono text-[11px] text-text-muted">
            <span>compute: Fluid ({runtime.region})</span>
            <span>db: {runtime.dbHost} (read-only)</span>
            <span>credential: {runtime.strategy}</span>
            <span>gateway: OIDC</span>
            <span>state on vercel: none</span>
          </div>
        </div>
      </header>

      {/* Main conversation column */}
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-4 py-6">
        {/* AI Gateway model & failover controls */}
        <section className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-card border border-edge bg-surface-sunken px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              <span className="font-medium text-text-muted">Primary model</span>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                disabled={busy}
                className="rounded-sm border border-edge bg-surface px-2 py-1 font-mono text-[11px] text-text"
              >
                {models.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.id}
                  </option>
                ))}
              </select>
            </label>

            <span className="font-mono text-[11px] text-text-subtle">
              fallback: {fallbackModel}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-text-muted">
              <input
                type="checkbox"
                checked={simulateFailover}
                onChange={(e) => setSimulateFailover(e.target.checked)}
                disabled={busy}
                className="accent-accent"
              />
              Simulate primary outage
            </label>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                disabled={busy}
                className="rounded-sm border border-edge px-2 py-1 text-[11px] text-text-muted hover:border-edge-strong hover:text-text"
              >
                Clear
              </button>
            )}
          </div>
        </section>

        {/* Empty state or thread */}
        {messages.length === 0 ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-1.5">
              <h2 className="text-lg font-semibold tracking-tight">
                Ask about stock, regional prices, or orders
              </h2>
              <p className="max-w-2xl text-sm leading-6 text-text-muted">
                Every price, stock count, and order detail is read live from the
                external retailer Postgres through narrow read-only tools. Switch
                models or test provider failover above without changing code.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.question}
                  type="button"
                  onClick={() => ask(ex.question)}
                  className="flex flex-col gap-1 rounded-card border border-edge bg-surface-sunken p-3 text-left transition hover:border-edge-strong"
                >
                  <span className="text-[11px] font-medium uppercase tracking-wide text-text-subtle">
                    {ex.label}
                  </span>
                  <span className="text-[13px] leading-5 text-text">
                    {ex.question}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ol aria-live="polite" className="flex flex-col gap-6">
            {messages.map((m) => (
              <MessageRow
                key={m.id}
                role={m.role}
                parts={m.parts as Part[]}
                metadata={m.metadata as TurnMetadata | undefined}
              />
            ))}
          </ol>
        )}

        {busy && (
          <p role="status" className="mt-4 flex items-center gap-2 text-xs text-text-muted">
            <span aria-hidden className="flex gap-0.5">
              <span className="dot-1">&bull;</span>
              <span className="dot-2">&bull;</span>
              <span className="dot-3">&bull;</span>
            </span>
            <span>Querying retailer data via AI Gateway...</span>
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-card border border-edge bg-danger-subtle px-3 py-2 text-sm text-danger"
          >
            {error.message}
          </p>
        )}

        <div ref={endRef} />

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(input);
          }}
          className="sticky bottom-0 mt-auto bg-surface pt-6 pb-4"
        >
          <div className="flex items-end gap-2 rounded-card border border-edge bg-surface-raised p-2 focus-within:border-edge-strong">
            <label htmlFor="question" className="sr-only">
              Your question
            </label>
            <textarea
              id="question"
              value={input}
              rows={1}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  ask(input);
                }
              }}
              placeholder="Ask about stock, prices, or an order..."
              className="max-h-32 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] text-text placeholder:text-text-subtle focus:outline-none"
            />
            {busy ? (
              <button
                type="button"
                onClick={stop}
                className="shrink-0 rounded-sm border border-edge px-3 py-2 text-xs font-medium text-text-muted hover:border-edge-strong hover:text-text"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="shrink-0 rounded-sm bg-accent px-3.5 py-2 text-xs font-medium text-accent-text hover:opacity-90 disabled:opacity-40"
              >
                Ask
              </button>
            )}
          </div>
        </form>
      </main>
    </div>
  );
}

function PersonaButton({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-sm border px-2.5 py-1 text-xs transition ${
        active
          ? "border-accent bg-accent text-accent-text font-medium"
          : "border-edge text-text-muted hover:border-edge-strong hover:text-text"
      }`}
    >
      {children}
    </button>
  );
}

function MessageRow({
  role,
  parts,
  metadata,
}: {
  role: string;
  parts: Part[];
  metadata?: TurnMetadata;
}) {
  const text = parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("");

  if (role === "user") {
    return (
      <li className="flex justify-end">
        <p className="max-w-[85%] rounded-card bg-accent px-3.5 py-2.5 text-[15px] leading-6 text-accent-text">
          {text}
        </p>
      </li>
    );
  }

  const toolCalls = parts.filter((p) => p.type.startsWith("tool-"));

  return (
    <li className="flex flex-col gap-2.5">
      {toolCalls.length > 0 && <ToolProvenance calls={toolCalls} />}

      {text && (
        <div className="prose-answer text-[15px] leading-7 text-text">
          <Streamdown>{text}</Streamdown>
        </div>
      )}

      {metadata && <TelemetryBar meta={metadata} />}
    </li>
  );
}

function ToolProvenance({ calls }: { calls: Part[] }) {
  const [showRaw, setShowRaw] = useState(false);

  return (
    <div className="rounded-card border border-edge bg-surface-sunken px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-text-muted">
          Retailer DB lookups ({calls.length})
        </span>
        <button
          type="button"
          onClick={() => setShowRaw(!showRaw)}
          className="font-mono text-[10px] text-text-subtle underline hover:text-text"
        >
          {showRaw ? "hide payloads" : "inspect payloads"}
        </button>
      </div>

      <ul className="mt-1.5 flex flex-col gap-1">
        {calls.map((part, i) => {
          const name = part.type.slice("tool-".length);
          const done = part.state === "output-available";
          const failed = part.state === "output-error";
          return (
            <li key={i} className="text-text-muted">
              <span className="mr-1.5 font-mono">
                {failed ? "x" : done ? "+" : "..."}
              </span>
              <span className="text-text">{TOOL_LABELS[name] ?? name}</span>
              <span className="ml-1.5 font-mono text-[10px] text-text-subtle">
                ({name})
              </span>
              {showRaw && (
                <pre className="mt-1 overflow-x-auto rounded-sm border border-edge bg-surface p-2 font-mono text-[10px] leading-4 text-text-muted">
                  {JSON.stringify(
                    { input: part.input, output: part.output ?? part.errorText },
                    null,
                    2,
                  )}
                </pre>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TelemetryBar({ meta }: { meta: TurnMetadata }) {
  const failedOver =
    meta.failoverSimulated || meta.servedModel !== meta.requestedModel;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-text-subtle">
      {failedOver ? (
        <span className="rounded-sm border border-accent-border bg-accent-subtle px-1.5 py-0.5 text-text">
          failover: {meta.requestedModel} -&gt; {meta.servedModel}
        </span>
      ) : (
        <span>model: {meta.servedModel}</span>
      )}
      {meta.latencyMs !== undefined && (
        <span>{(meta.latencyMs / 1000).toFixed(2)}s</span>
      )}
      {meta.totalTokens !== undefined && (
        <span>
          {meta.totalTokens} tokens ({meta.inputTokens ?? 0} in /{" "}
          {meta.outputTokens ?? 0} out)
        </span>
      )}
      {meta.costUsd && <span>cost: {meta.costUsd}</span>}
    </div>
  );
}
