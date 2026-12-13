import { useState, type FormEvent } from "react";
import { useMailClient, type CmdError } from "@nullinbox/client";

interface LoginScreenProps {
  /** Called after a successful login, so the shell can re-check auth status. */
  onAuthenticated: () => void;
}

/**
 * Username and password login. The password is sent to the runtime and never
 * persisted. The native app stores the returned session token in the OS
 * credential store; the web app receives it as an httpOnly cookie. The screen
 * carries no app name or logo. See docs/ARCHITECTURE.md, "Authentication flow",
 * and context.md rule 2.
 */
export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const client = useMailClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await client.login(username.trim(), password);
      onAuthenticated();
    } catch (err) {
      setError((err as CmdError)?.message ?? "Could not log in.");
    } finally {
      setSubmitting(false);
    }
  }

  const field =
    "h-9 w-full rounded-md border border-nm-line-2 bg-nm-field px-3 text-[14px] text-nm-ink outline-none placeholder:text-nm-ink-3 focus-visible:border-nm-accent";

  return (
    <div className="flex h-full items-center justify-center overflow-hidden bg-nm-bg px-8 py-6">
      <div className="w-full max-w-[340px]">
        <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-nm-ink-strong">
          Log in
        </h1>
        <p className="mt-1.5 text-[13.5px] text-nm-ink-2">
          Enter your username and password. The password is never stored; your session is kept in
          the platform session store.
        </p>
        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="username" className="text-[12.5px] font-medium text-nm-ink-2">
              Username
            </label>
            <input
              id="username"
              name="username"
              autoComplete="username"
              spellCheck={false}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className={field}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="password" className="text-[12.5px] font-medium text-nm-ink-2">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={field}
            />
          </div>
          {error ? (
            <p className="text-[12.5px] text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={submitting}
            className="h-9 rounded-md bg-nm-btn text-[13.5px] font-medium text-nm-btn-ink transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? "Logging in..." : "Log in"}
          </button>
        </form>
      </div>
    </div>
  );
}
