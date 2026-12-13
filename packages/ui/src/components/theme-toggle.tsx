import { Icon } from "@iconify/react";
import { useTheme, type Theme } from "@nullinbox/client";

import { monitor, moon, sun } from "../lib/icons";
import { cn } from "../lib/utils";

const OPTIONS: { value: Theme; label: string; icon: typeof monitor }[] = [
  { value: "light", label: "Light theme", icon: sun },
  { value: "dark", label: "Dark theme", icon: moon },
  { value: "system", label: "Follow system theme", icon: monitor },
];

/**
 * The appearance control: three equal icon buttons at the Notion scale, the
 * active choice carrying the selection ground. It fills the sidebar footer. See
 * docs/DESIGN.md decision 14 and context.md section 5.
 */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  return (
    <div role="group" aria-label="Appearance" className="flex w-full items-center gap-0.5">
      {OPTIONS.map((option) => {
        const selected = theme === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-label={option.label}
            aria-pressed={selected}
            title={option.label}
            onClick={() => {
              void setTheme(option.value).catch(() => {
                // The provider restores the previous theme on failure.
              });
            }}
            className={cn(
              "flex h-[26px] flex-1 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink",
              selected && "bg-nm-select text-nm-ink-strong",
            )}
          >
            <Icon icon={option.icon} className="size-[15px]" />
          </button>
        );
      })}
    </div>
  );
}
