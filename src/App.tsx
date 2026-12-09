import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { listen } from "@tauri-apps/api/event";

import { AdminPanel } from "@/components/admin-panel";
import { LoginScreen } from "@/components/login-screen";
import { MailView } from "@/components/layout/mail-view";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { mail, users } from "@/lib/icons";
import {
  getAuthStatus,
  logout,
  refreshAuthStatus,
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
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);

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
    setAdminOpen(false);
    setAdminNotice(null);
    setStatus({ authenticated: false, domain: null, isAdmin: false });
  }, []);

  // The server rejected an admin call with `forbidden`: the signed-in user is
  // no longer an admin. Show a notice and refresh the auth status so admin mode
  // hides. The backend also clears the stored flag on `forbidden`, so the local
  // refresh is authoritative even if `me` cannot be reached.
  const handleForbidden = useCallback(() => {
    setAdminOpen(false);
    setAdminNotice(
      "You no longer have admin access. Admin mode is hidden until an admin grants it again.",
    );
    refreshAuthStatus()
      .then(setStatus)
      .catch(() => refresh());
  }, [refresh]);

  // Admin mode is only valid while the signed-in user is an admin.
  useEffect(() => {
    if (!status?.isAdmin) setAdminOpen(false);
  }, [status?.isAdmin]);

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
      setAdminOpen(false);
      setAdminNotice(null);
      setStatus({ authenticated: false, domain: null, isAdmin: false });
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
          {status?.authenticated && status.isAdmin ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAdminOpen(true)}
            >
              <Icon icon={users} className="size-4" />
              Admin
            </Button>
          ) : null}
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
      {adminNotice ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 border-b bg-destructive/10 px-4 py-2 text-sm text-destructive"
        >
          <span>{adminNotice}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-destructive"
            onClick={() => setAdminNotice(null)}
          >
            Dismiss
          </Button>
        </div>
      ) : null}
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
      {status?.authenticated && status.isAdmin ? (
        <AdminPanel
          open={adminOpen}
          onClose={() => setAdminOpen(false)}
          onForbidden={handleForbidden}
          onSessionExpired={handleSessionExpired}
        />
      ) : null}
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
