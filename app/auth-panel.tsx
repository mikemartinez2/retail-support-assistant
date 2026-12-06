"use client";

/**
 * Sign in, sign up, sign out.
 *
 * A popover on the header rather than a routed page, because the assistant
 * is a support surface and sending someone away to a login screen mid
 * question is how you lose the question. A real storefront would already
 * have a session and this would not exist.
 *
 * The demo-account buttons are the part worth keeping. A reviewer should
 * never have to type a password to see the thing work, and two accounts are
 * offered rather than one because the interesting demo is signing in as one
 * customer and failing to read the other's order.
 */
import { useEffect, useRef, useState } from "react";
import { signIn, signOut, signUp, useSession } from "@/lib/auth/client.ts";

/**
 * Matches the users scripts/db-setup.mts creates and the password documented
 * in the README. A demo credential should be obvious, not hidden: hiding it
 * makes it look like a secret that leaked.
 */
const DEMO_ACCOUNTS = [
  { email: "dana.reyes@example.com", label: "Dana Reyes", hint: "two orders" },
  { email: "sam.okafor@example.com", label: "Sam Okafor", hint: "one order" },
];
const DEMO_PASSWORD = "demo-password-2026";

export function AuthPanel() {
  const { data: session, isPending } = useSession();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // Escape closes it, and so does a click outside. Both are what people
  // expect of a popover, and neither is free.
  useEffect(() => {
    if (!open) return;

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onClick(e: MouseEvent) {
      if (!panelRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  if (isPending) {
    return <div className="h-7 w-24 animate-pulse rounded-sm bg-surface-sunken" />;
  }

  if (session) {
    return (
      <div className="flex items-center gap-2">
        <span className="hidden text-xs text-text-muted sm:inline">
          {session.user.email}
        </span>
        <button
          onClick={() => void signOut()}
          className="rounded-sm border border-edge px-2.5 py-1.5 text-xs font-medium text-text-muted transition hover:border-edge-strong hover:text-text"
        >
          Sign out
        </button>
      </div>
    );
  }

  return (
    <div className="relative" ref={panelRef}>
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="rounded-sm bg-accent px-3 py-1.5 text-xs font-medium text-accent-text transition hover:opacity-90"
      >
        Sign in
      </button>
      {open && <SignInForm onDone={() => setOpen(false)} />}
    </div>
  );
}

function SignInForm({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<{ error?: { message?: string } | null }>) {
    setBusy(true);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "That did not work.");
      return;
    }
    onDone();
  }

  return (
    <div className="absolute right-0 z-20 mt-2 w-80 rounded-card border border-edge bg-surface-raised p-4 shadow-lg">
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-sm font-semibold">
            {mode === "signIn" ? "Sign in" : "Create an account"}
          </h2>
          <p className="mt-0.5 text-xs text-text-muted">
            Needed for order questions. Products, stock and prices work
            without it.
          </p>
        </div>

        {mode === "signIn" && (
          <div className="flex flex-col gap-1.5 rounded-sm border border-accent-border bg-accent-subtle p-2.5">
            <p className="text-[11px] font-medium text-text-muted">
              Demo accounts
            </p>
            {DEMO_ACCOUNTS.map((account) => (
              <button
                key={account.email}
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    signIn.email({
                      email: account.email,
                      password: DEMO_PASSWORD,
                    }),
                  )
                }
                className="flex items-baseline justify-between gap-2 rounded-sm bg-surface-raised px-2 py-1.5 text-left text-xs transition hover:border-edge-strong disabled:opacity-50"
              >
                <span className="font-medium">{account.label}</span>
                <span className="text-[11px] text-text-muted">
                  {account.hint}
                </span>
              </button>
            ))}
            <p className="text-[11px] leading-4 text-text-muted">
              Sign in as one and ask for the other&rsquo;s order number. It
              cannot be read.
            </p>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(() =>
              mode === "signIn"
                ? signIn.email({ email, password })
                : signUp.email({ email, password, name: name || email }),
            );
          }}
          className="flex flex-col gap-2"
        >
          {mode === "signUp" && (
            <Field
              label="Name"
              value={name}
              onChange={setName}
              autoComplete="name"
            />
          )}
          <Field
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            autoComplete="username"
            required
          />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete={
              mode === "signIn" ? "current-password" : "new-password"
            }
            required
          />

          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="rounded-sm bg-accent px-3 py-2 text-xs font-medium text-accent-text transition hover:opacity-90 disabled:opacity-50"
          >
            {busy
              ? "Working..."
              : mode === "signIn"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <button
          onClick={() => {
            setMode(mode === "signIn" ? "signUp" : "signIn");
            setError(null);
          }}
          className="text-xs text-text-muted underline decoration-dotted"
        >
          {mode === "signIn"
            ? "Create an account instead"
            : "I already have an account"}
        </button>
      </div>
    </div>
  );
}

/** A labelled input. The label is real, not a placeholder standing in. */
function Field({
  label,
  value,
  onChange,
  type = "text",
  autoComplete,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  autoComplete?: string;
  required?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-text-muted">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        required={required}
        className="rounded-sm border border-edge bg-surface px-2 py-1.5 text-sm text-text transition focus:border-edge-strong"
      />
    </label>
  );
}
