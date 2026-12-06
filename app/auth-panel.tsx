"use client";

/**
 * Sign in, sign up, sign out.
 *
 * One component with a mode toggle rather than two routed pages, because the
 * assistant is a panel on a storefront and sending a customer away to a
 * login page mid-question is how you lose the question. The real storefront
 * would already have a session and this would not exist; it is here because
 * a reviewer needs a way in.
 */
import { useState } from "react";
import { signIn, signOut, signUp, useSession } from "@/lib/auth/client.ts";

export function AuthPanel() {
  const { data: session, isPending } = useSession();
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  if (isPending) {
    return <span className="text-xs text-zinc-500">...</span>;
  }

  if (session) {
    return (
      <div className="flex items-center gap-3 text-xs">
        <span className="text-zinc-600 dark:text-zinc-400">
          {session.user.email}
        </span>
        <button
          onClick={() => void signOut()}
          className="rounded border border-zinc-300 px-2 py-1 text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Sign out
        </button>
      </div>
    );
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded border border-zinc-300 px-2 py-1 text-xs text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        Sign in
      </button>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result =
      mode === "signIn"
        ? await signIn.email({ email, password })
        : await signUp.email({ email, password, name: name || email });
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "That did not work.");
      return;
    }
    setOpen(false);
    setPassword("");
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950"
    >
      <p className="text-zinc-600 dark:text-zinc-400">
        {mode === "signIn"
          ? "Sign in to ask about your orders."
          : "Create an account."}
      </p>
      {mode === "signUp" && (
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name"
          autoComplete="name"
          className="rounded border border-zinc-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900"
        />
      )}
      <input
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="Email"
        type="email"
        required
        autoComplete="username"
        className="rounded border border-zinc-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900"
      />
      <input
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Password"
        type="password"
        required
        autoComplete={mode === "signIn" ? "current-password" : "new-password"}
        className="rounded border border-zinc-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900"
      />
      {error && <p className="text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-zinc-900 px-3 py-1 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {mode === "signIn" ? "Sign in" : "Create account"}
        </button>
        <button
          type="button"
          onClick={() => {
            setMode(mode === "signIn" ? "signUp" : "signIn");
            setError(null);
          }}
          className="text-zinc-600 underline dark:text-zinc-400"
        >
          {mode === "signIn" ? "Create one" : "I have an account"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="ml-auto text-zinc-500"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
