import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";

import { MailView } from "@/components/layout/mail-view";
import { SetupScreen } from "@/components/setup-screen";
import { ThemeToggle } from "@/components/theme-toggle";
import { mail } from "@/lib/icons";
import { getSetupStatus, type SetupStatus } from "@/lib/tauri";

/**
 * App shell: routes between the setup screen and the configured mail view based
 * on `get_setup_status`. The theme is owned by `ThemeProvider`.
 */
function App() {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    getSetupStatus()
      .then((next) => {
        setStatus(next);
        setError(null);
      })
      .catch((err) => setError(String(err?.message ?? err)));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <div className="flex items-center gap-2 font-semibold">
          <Icon icon={mail} className="size-5 text-primary" />
          nullinbox
        </div>
        <ThemeToggle />
      </header>
      <main className="min-h-0 flex-1">
        {error ? (
          <Centered className="text-destructive">{error}</Centered>
        ) : status === null ? (
          <Centered className="text-muted-foreground">Loading...</Centered>
        ) : status.configured ? (
          <MailView />
        ) : (
          <SetupScreen onConfigured={refresh} />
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
