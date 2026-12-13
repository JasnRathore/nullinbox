import { useState } from "react";
import { Icon } from "@iconify/react";
import type { Account, Label, LabelColor } from "@nullinbox/client";

import { MailAvatar } from "./avatar";
import { ThemeToggle } from "./theme-toggle";
import { Input } from "./ui/input";
import { MenuDivider, MenuItem, Popover } from "./ui/menu";
import { archive, file, inbox, mail, moreHorizontal, paperPlane, pencil, plus, shield, star, trash } from "../lib/icons";
import { LABEL_COLORS, LABEL_DOT, LABEL_SWATCH } from "../lib/labels";
import { cn } from "../lib/utils";

/** The mailbox a user selects in the sidebar. */
export type Mailbox = "inbox" | "starred" | "sent" | "drafts" | "archive";

/** The active mail filter: everything, unread only, or one label. */
export type LabelFilter = "all" | "unread" | number;

const MAILBOXES: { key: Mailbox; label: string; icon: typeof inbox }[] = [
  { key: "inbox", label: "Inbox", icon: inbox },
  { key: "starred", label: "Starred", icon: star },
  { key: "sent", label: "Sent", icon: paperPlane },
  { key: "drafts", label: "Drafts", icon: file },
  { key: "archive", label: "Archive", icon: archive },
];

interface AccountSidebarProps {
  username: string | null;
  isAdmin: boolean;
  accounts: Account[];
  selectedId: number | null;
  mailbox: Mailbox;
  unreadCount: number;
  adding: boolean;
  error: string | null;
  labels: Label[];
  labelsAvailable: boolean;
  labelFilter: LabelFilter;
  onSelect: (id: number) => void;
  onMailboxChange: (mailbox: Mailbox) => void;
  onFilterChange: (filter: LabelFilter) => void;
  onCompose: () => void;
  onAdd: () => void;
  onDelete: (account: Account) => void;
  onCreateLabel: (name: string, color: LabelColor) => Promise<boolean>;
  onDeleteLabel: (id: number) => void;
  labelError: string | null;
  onOpenAdmin: () => void;
  onLogout: () => void;
}

function Row({
  active,
  onClick,
  className,
  children,
}: {
  active: boolean;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-[6px] text-left text-[13.5px] text-nm-ink transition-colors hover:bg-nm-hover",
        active && "bg-nm-select font-semibold text-nm-ink-strong",
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * The account switcher, the mailbox list, the label filters, and the appearance
 * control. The desktop pane only; the mobile inbox uses the account pill and
 * the settings screen instead. See context.md sections 3, 5, and docs/DESIGN.md
 * decisions 8, 9, and 29.
 */
export function AccountSidebar({
  username,
  isAdmin,
  accounts,
  selectedId,
  mailbox,
  unreadCount,
  adding,
  error,
  labels,
  labelsAvailable,
  labelFilter,
  onSelect,
  onMailboxChange,
  onFilterChange,
  onCompose,
  onAdd,
  onDelete,
  onCreateLabel,
  onDeleteLabel,
  labelError,
  onOpenAdmin,
  onLogout,
}: AccountSidebarProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<LabelColor>("purple");
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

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

  const selected = accounts.find((account) => account.id === selectedId) ?? null;
  const ordered = selected
    ? [selected, ...accounts.filter((account) => account.id !== selected.id)]
    : accounts;

  return (
    <aside className="hidden w-[252px] shrink-0 flex-col border-r border-nm-line bg-nm-side px-[10px] py-3 md:flex">
      <div className="flex items-center justify-between px-[6px] pb-2">
        <span className="truncate text-[13.5px] font-semibold text-nm-ink-strong">
          {username ?? "Mail"}
        </span>
        <button
          type="button"
          aria-label="Compose"
          title="Compose"
          onClick={onCompose}
          className="flex size-[26px] items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
        >
          <Icon icon={pencil} className="size-[15px]" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <nav aria-label="Mailboxes" className="flex flex-col gap-px">
          {MAILBOXES.map((item) => {
            const active = mailbox === item.key;
            return (
              <Row
                key={item.key}
                active={active}
                onClick={() => onMailboxChange(item.key)}
                className="h-[30px]"
              >
                <Icon
                  icon={item.icon}
                  className={cn("size-[17px] shrink-0", active ? "text-nm-ink-strong" : "text-nm-ink-2")}
                />
                <span className="flex-1 truncate">{item.label}</span>
                {item.key === "inbox" && unreadCount > 0 ? (
                  <span className="pr-1 text-[12px] font-normal text-nm-ink-2">
                    {unreadCount}
                  </span>
                ) : null}
              </Row>
            );
          })}
        </nav>

        <section aria-label="Accounts" className="mt-4">
          <h2 className="px-[7px] pb-1 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
            Accounts
          </h2>
          {error && accounts.length > 0 ? (
            <p role="alert" className="px-[7px] pb-1 text-[12px] text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex flex-col gap-px">
            {ordered.length === 0 ? (
              <p className="flex items-center gap-2 px-[6px] py-1 text-[12.5px] text-nm-ink-2">
                <Icon icon={mail} className="size-4 shrink-0" />
                No accounts yet.
              </p>
            ) : (
              ordered.map((account, index) => {
                const isSelected = account.id === selectedId;
                return (
                  <div key={account.id}>
                    <div className="group relative">
                      <Row
                        active={isSelected}
                        onClick={() => onSelect(account.id)}
                        className="h-[34px] gap-2.5 pr-8"
                      >
                        <MailAvatar seed={account.name} className="size-[22px] text-[9px]" />
                        <span className="flex-1 truncate">{account.name}</span>
                        {isSelected && unreadCount > 0 ? (
                          <span
                            aria-hidden
                            className="mr-1 size-1.5 shrink-0 rounded-full bg-nm-accent"
                          />
                        ) : null}
                      </Row>
                      <button
                        type="button"
                        aria-label={`Delete ${account.address}`}
                        title="Delete account"
                        onClick={() => onDelete(account)}
                        className="absolute top-1/2 right-1 hidden size-6 -translate-y-1/2 items-center justify-center rounded-md text-nm-ink-2 hover:bg-nm-hover hover:text-nm-ink group-hover:flex focus-visible:flex"
                      >
                        <Icon icon={trash} className="size-[15px]" />
                      </button>
                    </div>
                    {isSelected && index === 0 && ordered.length > 1 ? (
                      <div className="my-[5px] border-t border-nm-line" />
                    ) : null}
                  </div>
                );
              })
            )}
            <button
              type="button"
              onClick={onAdd}
              disabled={adding}
              className="flex h-[34px] items-center gap-2.5 rounded-md px-[6px] text-left text-[13.5px] text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:opacity-50"
            >
              <span className="flex size-[22px] items-center justify-center rounded-full border border-dashed border-nm-line-2">
                <Icon icon={plus} className="size-3.5" />
              </span>
              {adding ? "Minting..." : "Add account"}
            </button>
          </div>
        </section>

        {labelsAvailable ? (
          <section aria-label="Labels" className="mt-4">
            <div className="flex items-center justify-between px-[7px] pb-1">
              <h2 className="text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
                Labels
              </h2>
              <button
                type="button"
                aria-label="New label"
                title="New label"
                onClick={() => setFormOpen((open) => !open)}
                className="flex size-5 items-center justify-center rounded text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
              >
                <Icon icon={plus} className="size-3.5" />
              </button>
            </div>

            {labelError ? (
              <p role="alert" className="px-[7px] pb-1 text-[12px] text-destructive">
                {labelError}
              </p>
            ) : null}

            <div className="flex flex-col gap-px">
              <Row
                active={labelFilter === "all"}
                onClick={() => onFilterChange("all")}
                className="h-[28px]"
              >
                <Icon icon={inbox} className="size-4 shrink-0 text-nm-ink-2" />
                All mail
              </Row>
              <Row
                active={labelFilter === "unread"}
                onClick={() => onFilterChange("unread")}
                className="h-[28px]"
              >
                <span aria-hidden className="ml-1 size-2 shrink-0 rounded-full bg-nm-accent" />
                <span className="ml-0.5">Unread</span>
              </Row>
              {labels.map((label) => (
                <div key={label.id} className="group relative">
                  <Row
                    active={labelFilter === label.id}
                    onClick={() => onFilterChange(label.id)}
                    className="h-[28px] pr-8"
                  >
                    <span
                      aria-hidden
                      className={cn("ml-1 size-2 shrink-0 rounded-full", LABEL_DOT[label.color])}
                    />
                    <span className="ml-0.5 flex-1 truncate">{label.name}</span>
                  </Row>
                  <button
                    type="button"
                    aria-label={`Delete label ${label.name}`}
                    title="Delete label"
                    onClick={() => onDeleteLabel(label.id)}
                    className="absolute top-1/2 right-1 hidden size-5 -translate-y-1/2 items-center justify-center rounded text-nm-ink-2 hover:bg-nm-hover hover:text-nm-ink group-hover:flex focus-visible:flex"
                  >
                    <Icon icon={trash} className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {formOpen ? (
              <form
                className="mt-1.5 space-y-2 rounded-md border border-nm-line bg-nm-panel p-2"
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
                  className="h-7 rounded-md border-nm-line-2 bg-nm-field text-[13px] shadow-none"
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
                        "size-4 rounded-full ring-offset-1 ring-offset-nm-panel transition",
                        LABEL_SWATCH[option],
                        color === option ? "ring-2 ring-nm-accent" : "opacity-70 hover:opacity-100",
                      )}
                    />
                  ))}
                </div>
                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    className="rounded-md px-2 py-1 text-[12.5px] text-nm-ink-2 hover:bg-nm-hover"
                    onClick={() => {
                      setFormOpen(false);
                      setName("");
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={name.trim().length === 0 || saving}
                    className="rounded-md bg-nm-btn px-2 py-1 text-[12.5px] font-medium text-nm-btn-ink disabled:opacity-50"
                  >
                    {saving ? "Adding..." : "Add"}
                  </button>
                </div>
              </form>
            ) : null}
          </section>
        ) : null}
      </div>

      <div className="relative mt-2 flex items-center justify-between border-t border-nm-line px-[6px] pt-2">
        <ThemeToggle />
        <button
          type="button"
          aria-label="More options"
          title="More options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
          className="flex size-[26px] items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
        >
          <Icon icon={moreHorizontal} className="size-[15px]" />
        </button>
        <Popover open={menuOpen} onClose={() => setMenuOpen(false)}>
          {isAdmin ? (
            <>
              <MenuItem
                icon={shield}
                onSelect={() => {
                  setMenuOpen(false);
                  onOpenAdmin();
                }}
              >
                Admin
              </MenuItem>
              <MenuDivider />
            </>
          ) : null}
          <MenuItem
            onSelect={() => {
              setMenuOpen(false);
              onLogout();
            }}
          >
            Log out
          </MenuItem>
        </Popover>
      </div>
    </aside>
  );
}
