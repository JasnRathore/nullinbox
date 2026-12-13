import { Icon } from "@iconify/react";
import { useTheme, type Account, type Theme } from "@nullinbox/client";

import { MailAvatar } from "./avatar";
import { arrowLeft, chevronRight, monitor, moon, plus, shield, sun, trash } from "../lib/icons";
import { cn } from "../lib/utils";

const APPEARANCE: { value: Theme; label: string; icon: typeof sun }[] = [
  { value: "light", label: "Light", icon: sun },
  { value: "dark", label: "Dark", icon: moon },
  { value: "system", label: "System", icon: monitor },
];

interface MobileSettingsProps {
  username: string | null;
  accounts: Account[];
  selectedId: number | null;
  adding: boolean;
  isAdmin: boolean;
  onSelect: (id: number) => void;
  onAdd: () => void;
  onDelete: (account: Account) => void;
  onOpenAdmin: () => void;
  onLogout: () => void;
  onBack: () => void;
}

/**
 * The mobile settings screen: appearance, accounts, and the account actions.
 * See context.md rule 6 and section 6.
 */
export function MobileSettings({
  username,
  accounts,
  selectedId,
  adding,
  isAdmin,
  onSelect,
  onAdd,
  onDelete,
  onOpenAdmin,
  onLogout,
  onBack,
}: MobileSettingsProps) {
  const { theme, setTheme } = useTheme();

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-nm-panel md:hidden">
      <header className="flex h-12 shrink-0 items-center gap-2 px-3">
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="flex size-8 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
        >
          <Icon icon={arrowLeft} className="size-[17px]" />
        </button>
        <h1 className="text-[17px] font-semibold text-nm-ink-strong">Settings</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        <section className="mt-2">
          <h2 className="pb-2 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
            Appearance
          </h2>
          <div
            role="group"
            aria-label="Appearance"
            className="flex items-center rounded-lg border border-nm-line p-0.5"
          >
            {APPEARANCE.map((option) => {
              const selected = theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    void setTheme(option.value).catch(() => {});
                  }}
                  className={cn(
                    "flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-[13px] transition-colors",
                    selected
                      ? "bg-nm-select font-medium text-nm-ink-strong"
                      : "text-nm-ink-2 hover:bg-nm-hover",
                  )}
                >
                  <Icon icon={option.icon} className="size-4" />
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="pt-2 text-[12px] text-nm-ink-3">
            Following the system switch repaints when the device changes.
          </p>
        </section>

        <section className="mt-6">
          <h2 className="pb-1 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
            Accounts
          </h2>
          <ul>
            {accounts.map((account) => (
              <li key={account.id} className="group flex items-center">
                <button
                  type="button"
                  onClick={() => onSelect(account.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
                >
                  <MailAvatar seed={account.name} className="size-[34px] text-[12px]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-nm-ink-strong">
                      {account.name}
                    </span>
                    <span className="block truncate text-[12px] text-nm-ink-2">
                      {account.address}
                    </span>
                  </span>
                  {account.id === selectedId ? (
                    <span className="text-[11px] text-nm-ink-3">Current</span>
                  ) : (
                    <Icon icon={chevronRight} className="size-4 shrink-0 text-nm-ink-3" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${account.address}`}
                  title="Delete account"
                  onClick={() => onDelete(account)}
                  className="flex size-8 items-center justify-center rounded-md text-nm-ink-2 hover:bg-nm-hover hover:text-nm-ink"
                >
                  <Icon icon={trash} className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={onAdd}
            disabled={adding}
            className="mt-1 flex w-full items-center gap-3 py-2 text-left text-[14px] text-nm-ink-2 transition-colors hover:text-nm-ink disabled:opacity-50"
          >
            <span className="flex size-[34px] items-center justify-center rounded-full border border-dashed border-nm-line-2">
              <Icon icon={plus} className="size-4" />
            </span>
            {adding ? "Minting..." : "Add account"}
          </button>
        </section>

        <section className="mt-6">
          <h2 className="pb-1 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
            Account
          </h2>
          <p className="py-2 text-[13.5px] text-nm-ink-2">{username ?? "Signed in"}</p>
          {isAdmin ? (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="flex w-full items-center gap-2 py-2.5 text-left text-[14px] text-nm-ink transition-colors hover:text-nm-ink-strong"
            >
              <Icon icon={shield} className="size-4 text-nm-ink-2" />
              Admin
            </button>
          ) : null}
          <button
            type="button"
            onClick={onLogout}
            className="flex w-full items-center gap-2 py-2.5 text-left text-[14px] text-destructive"
          >
            Log out
          </button>
        </section>
      </div>
    </div>
  );
}
