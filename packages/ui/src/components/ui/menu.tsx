import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "@iconify/react";

import { cn } from "../../lib/utils";

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  align?: "left" | "right";
  className?: string;
  children: ReactNode;
}

/** A small anchored menu that closes on an outside click or Escape. */
export function Popover({
  open,
  onClose,
  align = "right",
  className,
  children,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      role="menu"
      className={cn(
        "absolute top-full z-40 mt-1 min-w-[184px] rounded-lg border border-nm-line bg-nm-panel p-1 shadow-[var(--nm-shadow)]",
        align === "right" ? "right-0" : "left-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

interface MenuItemProps {
  /** When present, a leading icon is rendered. */
  icon?: Parameters<typeof Icon>[0]["icon"];
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}

/** One row inside a `Popover`. */
export function MenuItem({
  icon,
  destructive,
  disabled,
  onSelect,
  children,
}: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-nm-ink transition-colors hover:bg-nm-hover disabled:pointer-events-none disabled:opacity-50",
        destructive && "text-destructive hover:bg-destructive/10",
      )}
    >
      {icon ? <Icon icon={icon} className="size-4 shrink-0 text-nm-ink-2" /> : null}
      {children}
    </button>
  );
}

/** A hairline divider between menu groups. */
export function MenuDivider() {
  return <div className="my-1 border-t border-nm-line" />;
}
