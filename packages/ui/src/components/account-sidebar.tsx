import { useState } from "react";
import { Icon } from "@iconify/react";
import type { Account, Label, LabelColor } from "@nullinbox/client";

import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { mail, plus, trash } from "../lib/icons";
import { LABEL_COLORS, LABEL_DOT, LABEL_SWATCH } from "../lib/labels";
import { cn } from "../lib/utils";

/** The active mail filter: everything, unread only, or one label. */
export type LabelFilter = "all" | "unread" | number;

interface AccountSidebarProps {
  accounts: Account[];
  selectedId: number | null;
  adding: boolean;
  error: string | null;
  onSelect: (id: number) => void;
  onAdd: () => void;
  onDelete: (account: Account) => void;

  labels: Label[];
  labelsAvailable: boolean;
  labelFilter: LabelFilter;
  onFilterChange: (filter: LabelFilter) => void;
  onCreateLabel: (name: string, color: LabelColor) => Promise<boolean>;
  onDeleteLabel: (id: number) => void;
  labelError: string | null;
}

/**
 * The account switcher and the label filters. Accounts scope the mail area;
 * labels narrow the list without hiding which account owns the message. See
 * docs/DESIGN.md decisions 8, 9, and 29.
 */
export function AccountSidebar({
  accounts,
  selectedId,
  adding,
  error,
  onSelect,
  onAdd,
  onDelete,
  labels,
  labelsAvailable,
  labelFilter,
  onFilterChange,
  onCreateLabel,
  onDeleteLabel,
  labelError,
}: AccountSidebarProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<LabelColor>("purple");
  const [saving, setSaving] = useState(false);

  async function submitLabel() {
    const trimmed = name.trim();
    if (trimmed.length === 0 || saving) return;
    setSaving(true);
    const ok = await onCreateLabel(trimmed, color);
    setSaving(false);
    if (ok) {
      setName("");
      setFormOpen(false);
    }
  }

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-muted/20">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 className="text-sm font-semibold">Accounts</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label="Add account"
          title="Add account"
          onClick={onAdd}
          disabled={adding}
        >
          <Icon icon={plus} className="size-4" />
        </Button>
      </div>

      {error ? (
        <p role="alert" className="px-3 pb-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <nav aria-label="Accounts">
          {accounts.length === 0 ? (
            <p className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
              <Icon icon={mail} className="size-4 shrink-0" />
              No accounts yet.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {accounts.map((account) => {
                const selected = account.id === selectedId;
                return (
                  <li key={account.id} className="group relative">
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => onSelect(account.id)}
                      className={cn(
                        "flex w-full flex-col items-start gap-0.5 rounded-md px-3 py-2 pr-9 text-left transition-colors hover:bg-accent",
                        selected && "bg-accent",
                      )}
                    >
                      <span className="w-full truncate text-sm font-medium">
                        {account.name}
                      </span>
                      <span className="w-full truncate text-xs text-muted-foreground">
                        {account.address}
                      </span>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute top-1/2 right-1 size-7 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label={`Delete ${account.address}`}
                      title="Delete account"
                      onClick={() => onDelete(account)}
                    >
                      <Icon icon={trash} className="size-4" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        {labelsAvailable ? (
          <section aria-label="Labels" className="mt-3 border-t pt-3">
            <div className="flex items-center justify-between px-2 pb-1">
              <h2 className="text-sm font-semibold">Labels</h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label="New label"
                title="New label"
                onClick={() => setFormOpen((open) => !open)}
              >
                <Icon icon={plus} className="size-4" />
              </Button>
            </div>

            {labelError ? (
              <p role="alert" className="px-2 pb-1 text-xs text-destructive">
                {labelError}
              </p>
            ) : null}

            <ul className="flex flex-col gap-0.5">
              <li>
                <button
                  type="button"
                  aria-pressed={labelFilter === "all"}
                  onClick={() => onFilterChange("all")}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent",
                    labelFilter === "all" && "bg-accent font-medium",
                  )}
                >
                  <Icon icon={mail} className="size-4 shrink-0 text-muted-foreground" />
                  All mail
                </button>
              </li>
              <li>
                <button
                  type="button"
                  aria-pressed={labelFilter === "unread"}
                  onClick={() => onFilterChange("unread")}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent",
                    labelFilter === "unread" && "bg-accent font-medium",
                  )}
                >
                  <span
                    aria-hidden
                    className="ml-1 size-2 shrink-0 rounded-full bg-primary"
                  />
                  Unread
                </button>
              </li>
              {labels.map((label) => (
                <li key={label.id} className="group relative">
                  <button
                    type="button"
                    aria-pressed={labelFilter === label.id}
                    onClick={() => onFilterChange(label.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-left text-sm transition-colors hover:bg-accent",
                      labelFilter === label.id && "bg-accent font-medium",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "ml-1 size-2 shrink-0 rounded-full",
                        LABEL_DOT[label.color],
                      )}
                    />
                    <span className="truncate">{label.name}</span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute top-1/2 right-1 size-6 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={`Delete label ${label.name}`}
                    title="Delete label"
                    onClick={() => onDeleteLabel(label.id)}
                  >
                    <Icon icon={trash} className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>

            {formOpen ? (
              <form
                className="mt-2 space-y-2 rounded-md border bg-background p-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitLabel();
                }}
              >
                <Input
                  autoFocus
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Label name"
                  aria-label="Label name"
                  maxLength={60}
                  className="h-7 text-sm"
                />
                <div className="flex items-center gap-1.5" role="group" aria-label="Label colour">
                  {LABEL_COLORS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-label={option}
                      aria-pressed={color === option}
                      onClick={() => setColor(option)}
                      className={cn(
                        "size-4 rounded-full ring-offset-1 ring-offset-background transition",
                        LABEL_SWATCH[option],
                        color === option ? "ring-2 ring-ring" : "opacity-70 hover:opacity-100",
                      )}
                    />
                  ))}
                </div>
                <div className="flex items-center justify-end gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => {
                      setFormOpen(false);
                      setName("");
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    className="h-7 px-2"
                    disabled={name.trim().length === 0 || saving}
                  >
                    {saving ? "Adding..." : "Add"}
                  </Button>
                </div>
              </form>
            ) : null}
          </section>
        ) : null}
      </div>
    </aside>
  );
}
