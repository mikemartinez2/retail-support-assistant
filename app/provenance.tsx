"use client";

/**
 * Where an answer came from.
 *
 * Most chat interfaces hide tool calls, and for a consumer product that is
 * right. Here it is the product: the assistant's claim is that it never
 * quotes a figure it did not read, and the only way a retailer believes that
 * claim is to watch it being kept.
 *
 * So this is designed rather than dumped. Three levels, in the order people
 * want them:
 *
 *   1. A readable line per lookup, which is what a customer sees.
 *   2. The values that came back, formatted, for someone following along.
 *   3. The raw payload, for the reviewer who is right not to take level 2 on
 *      trust. A summary nobody can check is worth nothing.
 */
import { useState } from "react";
import { describeToolCall } from "@/lib/tool-labels.ts";

export interface ToolCallPart {
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

export function Provenance({
  calls,
}: {
  calls: { name: string; part: ToolCallPart }[];
}) {
  const [open, setOpen] = useState(false);
  if (calls.length === 0) return null;

  const settled = calls.filter((c) => c.part.state === "output-available");
  const failed = calls.filter((c) => c.part.state === "output-error");
  const running = calls.length - settled.length - failed.length;

  return (
    <div className="rounded-card border border-edge bg-surface-sunken">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <SourceIcon />
        <span className="text-xs font-medium text-text-muted">
          {/*
            A refused lookup is still a lookup, so it counts toward the
            total. Reporting "0 lookups, 1 failed" read as a contradiction
            the first time a question crossed the identity boundary, which
            is the one moment this panel most needs to be clear about.
          */}
          {running > 0
            ? "Reading the retailer's data"
            : `From ${calls.length} ${
                calls.length === 1 ? "lookup" : "lookups"
              } in the retailer's data`}
          {failed.length > 0 &&
            (failed.length === calls.length
              ? ", which returned nothing"
              : `, ${failed.length} of which returned nothing`)}
        </span>
        <Chevron open={open} />
      </button>

      {/*
        The readable list is always visible. Collapsing it would hide the
        thing worth showing, and the toggle only controls the detail.
      */}
      <ul className="flex flex-col gap-1 px-3 pb-2">
        {calls.map(({ name, part }, i) => (
          <Row key={i} name={name} part={part} showDetail={open} />
        ))}
      </ul>
    </div>
  );
}

function Row({
  name,
  part,
  showDetail,
}: {
  name: string;
  part: ToolCallPart;
  showDetail: boolean;
}) {
  const [raw, setRaw] = useState(false);
  const label = describeToolCall(name, part.input);
  const done = part.state === "output-available";
  const failed = part.state === "output-error";

  return (
    <li className="text-xs">
      <div className="flex items-start gap-2">
        <StatusMark done={done} failed={failed} />
        <span className="text-text-muted">
          <span className={failed ? "text-danger" : "text-text"}>
            {done || failed ? label.done : label.running}
          </span>
          {label.detail && <span> {label.detail}</span>}
        </span>
      </div>

      {showDetail && (done || failed) && (
        <div className="mt-1.5 mb-2 ml-5 flex flex-col items-start gap-1.5">
          {failed ? (
            <p className="text-danger">{part.errorText}</p>
          ) : (
            <Values output={part.output} />
          )}

          <button
            onClick={() => setRaw(!raw)}
            aria-expanded={raw}
            className="self-start rounded-sm border border-edge px-1.5 py-0.5 font-mono text-[10px] text-text-subtle transition hover:border-edge-strong hover:text-text-muted"
          >
            {raw ? "hide payload" : "payload"}
          </button>

          {raw && (
            <pre className="overflow-x-auto rounded-sm border border-edge bg-surface p-2 font-mono text-[10px] leading-5 text-text-muted">
              {JSON.stringify({ input: part.input, output: part.output }, null, 2)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The values that came back, as rows.
 *
 * Deliberately shallow. This renders the top level of whatever a tool
 * returned and stops, nesting arrays of objects into a count rather than
 * recursing. A generic deep JSON renderer would be more code, slower to
 * read, and would turn the interesting values into a tree to navigate. The
 * raw payload is one click away for anything this flattens.
 */
function Values({ output }: { output: unknown }) {
  if (output === null || typeof output !== "object") {
    return <p className="text-text-muted">{String(output)}</p>;
  }

  const entries = Object.entries(output as Record<string, unknown>).filter(
    ([, v]) => v !== undefined,
  );
  if (entries.length === 0) {
    return <p className="text-text-subtle">Nothing came back.</p>;
  }

  return (
    <dl className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {entries.map(([key, value]) => (
        <div key={key} className="col-span-2 grid grid-cols-subgrid">
          <dt className="font-mono text-[10px] text-text-subtle">{key}</dt>
          <dd className="text-text-muted">{brief(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One value, short enough to sit on a line. */
function brief(value: unknown): string {
  if (value === null) return "none";
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    // Rows of objects become a count: the interesting thing about eleven
    // inventory rows is that there are eleven.
    if (typeof value[0] === "object") {
      return `${value.length} ${value.length === 1 ? "row" : "rows"}`;
    }
    return value.join(", ");
  }
  if (typeof value === "object") return "see raw";
  const text = String(value);
  return text.length > 160 ? `${text.slice(0, 160)}...` : text;
}

/* ---- marks -------------------------------------------------------------- */

function StatusMark({ done, failed }: { done: boolean; failed: boolean }) {
  if (failed) {
    return (
      <span aria-hidden className="mt-[3px] text-danger">
        &#10005;
      </span>
    );
  }
  if (done) {
    return (
      <span aria-hidden className="mt-[3px] text-accent">
        &#10003;
      </span>
    );
  }
  return (
    <span aria-hidden className="mt-[3px] text-text-subtle">
      &#8943;
    </span>
  );
}

function SourceIcon() {
  return (
    <svg
      aria-hidden
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      className="shrink-0 text-text-subtle"
    >
      <ellipse cx="8" cy="3.5" rx="5.5" ry="2.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.5 3.5v9c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2v-9" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.5 8c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      className={`ml-auto shrink-0 text-text-subtle transition-transform ${
        open ? "rotate-180" : ""
      }`}
    >
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
