import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";

import { Button } from "@/components/ui/button";
import { mail, moon, sun } from "@/lib/icons";

type Theme = "light" | "dark";

function initialTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

/**
 * Placeholder shell. Later slices replace this with real routing between the
 * setup screen and the mail view. For now it proves the UI foundation: a
 * Tailwind-styled layout, a shadcn/ui Button, and coolicons icons, in both
 * light and dark.
 */
function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  return (
    <main className="flex min-h-full items-center justify-center bg-background p-8 text-foreground">
      <div className="flex w-full max-w-sm flex-col items-center gap-6 rounded-xl border bg-card p-8 text-card-foreground shadow-sm">
        <Icon icon={mail} className="size-10 text-primary" />
        <div className="space-y-1 text-center">
          <h1 className="text-xl font-semibold tracking-tight">nullinbox</h1>
          <p className="text-sm text-muted-foreground">
            UI foundation ready. No accounts yet.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          <Icon icon={theme === "dark" ? sun : moon} />
          {theme === "dark" ? "Light" : "Dark"} mode
        </Button>
      </div>
    </main>
  );
}

export default App;
