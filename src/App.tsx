import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";

import { SetupScreen } from "@/components/setup-screen";
import { Button } from "@/components/ui/button";
import { mail, moon, sun } from "@/lib/icons";
import { getSetupStatus, type ConfigSource, type SetupStatus } from "@/lib/tauri";

type Theme = "light" | "dark";

function initialTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

/**
 * App shell: follows the OS theme, then routes between the setup screen and the
 * mail view based on `get_setup_status`. The mail view itself arrives in a later
 * slice; the configured branch is a placeholder until then.
 */
function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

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
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Toggle theme"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          <Icon icon={theme === "dark" ? sun : moon} />
        </Button>
      </header>
      <main className="min-h-0 flex-1">
        {error ? (
          <Centered className="text-destructive">{error}</Centered>
        ) : status === null ? (
          <Centered className="text-muted-foreground">Loading...</Centered>
        ) : status.configured ? (
          <ConfiguredPlaceholder
            domain={status.domain}
            source={status.configSource}
          />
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

function ConfiguredPlaceholder({
  domain,
  source,
}: {
  domain: string | null;
  source: ConfigSource;
}) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-sm space-y-2 text-center">
        <Icon icon={mail} className="mx-auto size-10 text-primary" />
        <h1 className="text-xl font-semibold tracking-tight">
          Configuration ready
        </h1>
        <p className="text-sm text-muted-foreground">
          Domain{" "}
          <span className="font-medium text-foreground">{domain}</span> is
          configured (source: {source}). The mail list and accounts arrive in the
          next slices.
        </p>
      </div>
    </div>
  );
}

export default App;
