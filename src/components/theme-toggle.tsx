import { Icon } from "@iconify/react";

import { Button } from "@/components/ui/button";
import { monitor, moon, sun } from "@/lib/icons";
import { useTheme } from "@/lib/theme";
import type { Theme } from "@/lib/tauri";

const OPTIONS: { value: Theme; label: string; icon: typeof monitor }[] = [
  { value: "system", label: "Follow system theme", icon: monitor },
  { value: "light", label: "Light theme", icon: sun },
  { value: "dark", label: "Dark theme", icon: moon },
];

/**
 * Compact three-option appearance control for the header. See docs/DESIGN.md
 * decision 14.
 */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  return (
    <div
      role="group"
      aria-label="Appearance"
      className="flex items-center rounded-md border bg-background p-0.5"
    >
      {OPTIONS.map((option) => {
        const selected = theme === option.value;
        return (
          <Button
            key={option.value}
            type="button"
            variant={selected ? "secondary" : "ghost"}
            size="icon"
            className="size-7"
            aria-label={option.label}
            aria-pressed={selected}
            title={option.label}
            onClick={() => {
              void setTheme(option.value).catch(() => {
                // The provider restores the previous theme on failure.
              });
            }}
          >
            <Icon icon={option.icon} className="size-4" />
          </Button>
        );
      })}
    </div>
  );
}