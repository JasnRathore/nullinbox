import { Icon } from "@iconify/react";

import { Button } from "@/components/ui/button";
import { mail, plus, trash } from "@/lib/icons";
import type { Account } from "@/lib/tauri";
import { cn } from "@/lib/utils";

interface AccountSidebarProps {
  accounts: Account[];
  selectedId: number | null;
  adding: boolean;
  error: string | null;
  onSelect: (id: number) => void;
  onAdd: () => void;
  onDelete: (account: Account) => void;
}

/**
 * The account switcher. Lists the minted addresses; one click scopes the mail
 * area to that account. See docs/DESIGN.md decisions 8 and 9.
 */
export function AccountSidebar({
  accounts,
  selectedId,
  adding,
  error,
  onSelect,
  onAdd,
  onDelete,
}: AccountSidebarProps) {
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

      <nav aria-label="Accounts" className="min-h-0 flex-1 overflow-y-auto p-2">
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
    </aside>
  );
}