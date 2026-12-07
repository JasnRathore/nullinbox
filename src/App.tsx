import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { listen } from "@tauri-apps/api/event";

import { LoginScreen } from "@/components/login-screen";
import { MailView } from "@/components/layout/mail-view";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { mail } from "@/lib/icons";
import {
  getAuthStatus,
  logout,
  type AuthStatus,
  type PollAuthErrorPayload,
} from "@/lib/tauri";

/**
 * App shell: routes between the login screen and the mail view based on
 * `get_auth_status`. A `poll-auth-error` carrying `session_expired` sends the
 * shell back to login. The theme is owned by `ThemeProvider`.
 */
function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const refresh = useCallback(() => {
    getAuthStatus()
      .then((next) => {
        setStatus(next);
        setError(null);
      })
      .catch((err) => setError(String(err?.message ?? err)));
  }, []);

  // Return to the login screen without touching any unsent compose draft. Used
  // by both the poll's expired-session event and a send rejected with
  // `unauthorized`.
  const handleSessionExpired = useCallback(() => {
    setStatus({ authenticated: false, domain: null });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // A session that expires while the app is open returns to the login screen.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<PollAuthErrorPayload>("poll-auth-error", (event) => {
      if (event.payload.code !== "session_expired") return;
      handleSessionExpired();
    }).then((dispose) => {
      if (active) {
        unlisten = dispose;
      } else {
        dispose();
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [handleSessionExpired]);

  const handleLogout = useCallback(async () => {
    setLoggingOut(true);
    setError(null);
    try {
      await logout();
      setStatus({ authenticated: false, domain: null });
    } catch (err) {
      setError(String((err as { message?: string })?.message ?? err));
    } finally {
      setLoggingOut(false);
    }
  }, []);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2 font-semibold">
          <Icon icon={mail} className="size-5 text-primary" />
          nullinbox
        </div>
        <div className="flex items-center gap-2">
          {status?.authenticated ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleLogout()}
              disabled={loggingOut}
            >
              {loggingOut ? "Logging out..." : "Log out"}
            </Button>
          ) : null}
          <ThemeToggle />
        </div>
      </header>
      <main className="min-h-0 flex-1">
        {error ? (
          <Centered className="text-destructive">{error}</Centered>
        ) : status === null ? (
          <Centered className="text-muted-foreground">Loading...</Centered>
        ) : status.authenticated ? (
          <MailView onSessionExpired={handleSessionExpired} />
        ) : (
          <LoginScreen onAuthenticated={refresh} />
        )}
      </main>
    </div>
  );
}

function Centered({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex h-full items-center justify-center p-8 text-sm ${className ?? ""}`}>
      {children}
    </div>
  );
}

export default App;
