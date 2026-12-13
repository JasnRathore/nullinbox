import { Icon } from "@iconify/react";
import type { Account } from "@nullinbox/client";

import { MailAvatar } from "./avatar";
import { check, chevronRight, plus, settings } from "../lib/icons";
import { cn } from "../lib/utils";

interface AccountsSheetProps {
  open: boolean;
  accounts: Account[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onAdd: () => void;
  /** Leaves the sheet for Settings, where accounts are managed. */
  onManage: () => void;
  onClose: () => void;
}

/**
 * The mobile account switcher: a bottom sheet over the inbox with the current
 * mailbox checked. See context.md section 6.
 */
export function AccountsSheet({
  open,
  accounts,
  selectedId,
  onSelect,
  onAdd,
  onManage,
  onClose,
}: AccountsSheetProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <button
        type="button"
        aria-label="Close account switcher"
        onClick={onClose}
        className="absolute inset-0 bg-[var(--nm-scrim)]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Switch account"
        className="absolute inset-x-0 bottom-0 rounded-t-[20px] bg-nm-panel pb-7 shadow-[var(--nm-shadow)]"
      >
        <div className="mx-auto mt-2 mb-3 h-1 w-9 rounded-full bg-nm-line-2" />
        <p className="px-5 pb-2 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
          Switch account
        </p>
        <ul className="px-2">
          {accounts.map((account) => {
            const selected = account.id === selectedId;
            return (
              <li key={account.id}>
                <button
                  type="button"
                  onClick={() => onSelect(account.id)}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-nm-hover"
                >
                  <MailAvatar seed={account.name} className="size-8 text-[11px]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium text-nm-ink-strong">
                      {account.name}
                    </span>
                    <span className="block truncate text-[12px] text-nm-ink-2">
                      {account.address}
                    </span>
                  </span>
                  {selected ? (
                    <Icon icon={check} className="size-4 shrink-0 text-nm-accent" />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-1 border-t border-nm-line px-2 pt-1">
          <button
            type="button"
            onClick={onAdd}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[14px] text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
          >
            <span className="flex size-8 items-center justify-center rounded-full border border-dashed border-nm-line-2">
              <Icon icon={plus} className="size-4" />
            </span>
            Add account
          </button>
          <button
            type="button"
            onClick={onManage}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[14px] text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
          >
            <span className="flex size-8 items-center justify-center rounded-full bg-nm-field">
              <Icon icon={settings} className="size-4" />
            </span>
            Manage accounts
            <Icon icon={chevronRight} className="ml-auto size-4 text-nm-ink-3" />
          </button>
        </div>
        <div className={cn("mx-auto mt-3 h-1 w-32 rounded-full bg-nm-ink-strong/80")} />
      </div>
    </div>
  );
}
