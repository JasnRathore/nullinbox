import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";

import { ComposeDialog } from "@/components/compose";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { AccountSidebar } from "@/components/layout/account-sidebar";
import { Button } from "@/components/ui/button";
import { mail, paperPlane, plus } from "@/lib/icons";
import {
  addAccount,
  deleteAccount,
  listAccounts,
  type Account,
  type CmdError,
} from "@/lib/tauri";

function messageOf(error: unknown, fallback: string): string {
  const message = (error as CmdError | undefined)?.message;
  return typeof message === "string" && message.length > 0 ? message : fallback;
}

/**
 * The configured view: account sidebar on the left, mail area on the right.
 * Selecting an account scopes the mail area to it. The mail list itself arrives
 * in a later slice, so the area holds a placeholder for the selected account.
 */
export function MailView() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Account | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [sentFrom, setSentFrom] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listAccounts()
      .then((list) => {
        if (!active) return;
        setAccounts(list);
        setSelectedId(list[0]?.id ?? null);
      })
      .catch((err) => {
        if (active) setError(messageOf(err, "Could not load accounts."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // A sent confirmation is brief; clear it on its own.
  useEffect(() => {
    if (!sentFrom) return;
    const timer = window.setTimeout(() => setSentFrom(null), 5000);
    return () => window.clearTimeout(timer);
  }, [sentFrom]);

  const handleAdd = useCallback(async () => {
    setError(null);
    setAdding(true);
    try {
      const account = await addAccount();
      setAccounts((current) => [...current, account]);
      setSelectedId(account.id);
    } catch (err) {
      setError(messageOf(err, "Could not add an account."));
    } finally {
      setAdding(false);
    }
  }, []);

  function handleSent() {
    const account = accounts.find((item) => item.id === selectedId);
    setComposeOpen(false);
    setSentFrom(account?.address ?? null);
  }

  function requestDelete(account: Account) {
    setDeleteError(null);
    setPendingDelete(account);
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAccount(pendingDelete.id);
      const remaining = accounts.filter((a) => a.id !== pendingDelete.id);
      setAccounts(remaining);
      if (selectedId === pendingDelete.id) {
        setSelectedId(remaining[0]?.id ?? null);
      }
      setPendingDelete(null);
    } catch (err) {
      setDeleteError(messageOf(err, "Could not delete the account."));
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
        Loading accounts...
      </div>
    );
  }

  const selected = accounts.find((account) => account.id === selectedId) ?? null;

  return (
    <div className="flex h-full min-h-0">
      <AccountSidebar
        accounts={accounts}
        selectedId={selectedId}
        adding={adding}
        error={accounts.length === 0 ? null : error}
        onSelect={setSelectedId}
        onAdd={() => void handleAdd()}
        onDelete={requestDelete}
      />

      <section className="flex min-w-0 flex-1 flex-col">
        {selected ? (
          <>
            <header className="border-b px-6 py-4">
              <h1 className="truncate text-lg font-semibold">{selected.name}</h1>
              <p className="truncate text-sm text-muted-foreground">
                {selected.address}
              </p>
            </header>
            {sentFrom ? (
              <p
                role="status"
                className="border-b bg-muted/40 px-6 py-2 text-sm text-muted-foreground"
              >
                Message sent from {sentFrom}.
              </p>
            ) : null}
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between px-6 py-3">
                <h2 className="text-sm font-medium">Mail list</h2>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setComposeOpen(true)}
                >
                  <Icon icon={paperPlane} />
                  Compose
                </Button>
              </div>
              <div className="flex flex-1 items-center justify-center p-8 text-center">
                <div className="max-w-sm space-y-2">
                  <Icon
                    icon={mail}
                    className="mx-auto size-10 text-muted-foreground"
                  />
                  <p className="text-sm font-medium">Your mail list is empty</p>
                  <p className="text-sm text-muted-foreground">
                    Messages for this account will appear here. Fetching and
                    reading arrive in a later slice.
                  </p>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="flex h-full flex-1 items-center justify-center p-8">
            <div className="max-w-sm space-y-3 text-center">
              <Icon icon={mail} className="mx-auto size-10 text-primary" />
              <h1 className="text-xl font-semibold tracking-tight">
                No accounts yet
              </h1>
              <p className="text-sm text-muted-foreground">
                Add an account to mint an address like{" "}
                <span className="font-medium text-foreground">
                  jazz-hornet-42@example.com
                </span>{" "}
                and start your mail list.
              </p>
              <Button onClick={() => void handleAdd()} disabled={adding}>
                <Icon icon={plus} />
                {adding ? "Minting..." : "Add account"}
              </Button>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete account?"
        description={
          pendingDelete ? (
            <>
              This permanently deletes{" "}
              <span className="font-medium text-foreground">
                {pendingDelete.address}
              </span>{" "}
              and its messages. This cannot be undone.
            </>
          ) : null
        }
        confirmLabel="Delete account"
        busy={deleting}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (deleting) return;
          setPendingDelete(null);
          setDeleteError(null);
        }}
      />

      {selected ? (
        <ComposeDialog
          open={composeOpen}
          accounts={accounts}
          defaultAccountId={selected.id}
          onSent={handleSent}
          onClose={() => setComposeOpen(false)}
        />
      ) : null}
    </div>
  );
}