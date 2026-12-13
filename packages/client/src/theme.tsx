import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { useMailClient } from "./mail-client";
import type { Theme } from "./types";

interface ThemeContextValue {
  /** The saved preference: system, light, or dark. */
  theme: Theme;
  /** Persist a new preference and apply it immediately. */
  setTheme: (theme: Theme) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * Apply the preference to the document. `system` resolves through
 * `prefers-color-scheme`; light and dark force the mode. See docs/DESIGN.md
 * decision 14.
 */
function applyTheme(theme: Theme) {
  const dark = theme === "dark" || (theme === "system" && systemPrefersDark());
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  // The stored choice and the resolved palette, per context.md section 8.
  root.dataset.themeMode = theme;
  root.dataset.theme = dark ? "dark" : "light";
}

/**
 * The theme provider. It reads and persists the preference through the
 * `MailClient`, so the same component serves the native and web apps. Mount it
 * inside a `MailClientProvider`.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const client = useMailClient();
  const [theme, setThemeState] = useState<Theme>("system");

  // Load the persisted preference once on mount.
  useEffect(() => {
    let active = true;
    client
      .getSettings()
      .then((settings) => {
        if (active) setThemeState(settings.theme);
      })
      .catch(() => {
        // Keep the OS-following default if settings cannot be read.
      });
    return () => {
      active = false;
    };
  }, [client]);

  // Apply the theme and, while following the system, react to OS changes.
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;

    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => applyTheme(theme);
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, [theme]);

  const setTheme = useCallback(
    async (next: Theme) => {
      const previous = theme;
      setThemeState(next);
      try {
        await client.setTheme(next);
      } catch (error) {
        setThemeState(previous);
        throw error;
      }
    },
    [theme, client],
  );

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return value;
}
