import { useCallback, useEffect, useState } from "react";
import { useMailClient, type AuthStatus } from "@nullinbox/client";

import { AdminPanel } from "./admin-panel";
import { LoginScreen } from "./login-screen";
import { MailView } from "./mail-view";

/**
 * App shell: routes between the login screen and the mail surface based on
 * `getAuthStatus`. A poll auth failure carrying `session_expired` sends the
 * shell back to login. The theme is owned by `ThemeProvider`.
 *
 * There is no branded header: the Notion direction has no app name or window
 * chrome. Admin mode and log out live in the sidebar menu (desktop) and
 * Settings (mobile). See context.md rules 1, 2, and 7.
 */
export function AppShell() {
  const client = useMailClient();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    client
      .getAuthStatus()
      .then((next) => {
        setStatus(next);
        setError(null);
      })
      .catch((err) => setError(String(err?.message ?? err)));
  }, [client]);

  const handleSessionExpired = useCallback(() => {
    setAdminOpen(false);
    setAdminNotice(null);
    setStatus({ authenticated: false, domain: null, isAdmin: false });
  }, []);

  const handleForbidden = useCallback(() => {
    setAdminOpen(false);
    setAdminNotice(
      "You no longer have admin access. Admin mode is hidden until an admin grants it again.",
    );
    client
      .refreshAuthStatus()
      .then(setStatus)
      .catch(() => refresh());
  }, [client, refresh]);

  useEffect(() => {
    if (!status?.isAdmin) setAdminOpen(false);
  }, [status?.isAdmin]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    return client.onPollAuthError((payload) => {
      if (payload.code !== "session_expired") return;
      handleSessionExpired();
    });
  }, [client, handleSessionExpired]);

  const handleLogout = useCallback(async () => {
    setError(null);
    try {
      await client.logout();
      setAdminOpen(false);
      setAdminNotice(null);
      setStatus({ authenticated: false, domain: null, isAdmin: false });
    } catch (err) {
      setError(String((err as { message?: string })?.message ?? err));
    }
  }, [client]);

  if (error) {
    return <Centered className="text-destructive">{error}</Centered>;
  }
  if (status === null) {
    return <Centered className="text-nm-ink-2">Loading...</Centered>;
  }

  return (
    <div className="flex h-full flex-col bg-nm-bg text-nm-ink">
      {adminNotice ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-nm-line bg-destructive/10 px-4 py-2 text-[12.5px] text-destructive"
        >
          <span>{adminNotice}</span>
          <button
            type="button"
            className="rounded-md px-2 py-1 hover:bg-destructive/10"
            onClick={() => setAdminNotice(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      <main className="min-h-0 flex-1">
        {status.authenticated ? (
          <MailView
            username={status.username ?? null}
            isAdmin={status.isAdmin}
            onOpenAdmin={() => setAdminOpen(true)}
            onLogout={() => void handleLogout()}
            onSessionExpired={handleSessionExpired}
          />
        ) : (
          <LoginScreen onAuthenticated={refresh} />
        )}
      </main>
      {status.authenticated && status.isAdmin ? (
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
    <div
      className={`flex h-full items-center justify-center bg-nm-bg p-8 text-[13.5px] ${className ?? ""}`}
    >
      {children}
    </div>
  );
}
