import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { ComposeDialog } from "@/components/compose";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { AccountSidebar } from "@/components/layout/account-sidebar";
import { ReadingView } from "@/components/layout/reading-view";
import { Button } from "@/components/ui/button";
import { mail, paperclip, paperPlane, plus, reload, shieldWarning, trash } from "@/lib/icons";
import {
  addAccount,
  deleteAccount,
  deleteMessage,
  getMessage,
  listAccounts,
  listMessages,
  markRead,
  pollNow,
  type Account,
  type CmdError,
  type MessageFull,
  type MessageSummary,
  type PollAuthErrorPayload,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

function messageOf(error: unknown, fallback: string): string {
  const message = (error as CmdError | undefined)?.message;
  return typeof message === "string" && message.length > 0 ? message : fallback;
}

/** A short local rendering of the stored ISO 8601 timestamp. */
function formatReceivedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The configured view: account sidebar on the left, the selected account's
 * mail list on the right. The list reloads on the `mail-refresh` event; a
 * `poll-auth-error` shows an attention banner until the next refresh. See
 * docs/ARCHITECTURE.md, "Events".
 */
export function MailView({
  onSessionExpired,
}: {
  /** Returns the shell to the login state, e.g. after an expired send. */
  onSessionExpired: () => void;
}) {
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

  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // The reading view is a separate view. Opening a message loads its full
  // content and marks it read. See docs/DESIGN.md decision 9 and docs/STATES.md,
  // "Message flow".
  const [openMessageId, setOpenMessageId] = useState<number | null>(null);
  const [openMessage, setOpenMessage] = useState<MessageFull | null>(null);
  const [openMessageLoading, setOpenMessageLoading] = useState(false);
  const [openMessageError, setOpenMessageError] = useState<string | null>(null);

  // A pending permanent delete, from the mail list or the reading view.
  const [pendingDeleteMessage, setPendingDeleteMessage] = useState<{
    id: number;
    label: string;
  } | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [deleteMessageError, setDeleteMessageError] = useState<string | null>(null);

  // The event listener reads the live selection without resubscribing.
  const selectedIdRef = useRef<number | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // The startup poll runs before this view subscribes, so the view asks for
  // one cycle after subscribing. This keeps that to a single call.
  const startupPolled = useRef(false);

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

  // Load the selected account's mail list, newest first.
  useEffect(() => {
    if (selectedId == null) {
      setMessages([]);
      setMessagesError(null);
      return;
    }
    let active = true;
    setMessages([]);
    setMessagesLoading(true);
    setMessagesError(null);
    listMessages(selectedId)
      .then((list) => {
        if (active) setMessages(list);
      })
      .catch((err) => {
        if (active) setMessagesError(messageOf(err, "Could not load messages."));
      })
      .finally(() => {
        if (active) setMessagesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  // Reload the list when the new selection differs from the one that was
  // current when the load started.
  const reloadMessages = useCallback(async (accountId: number) => {
    try {
      const list = await listMessages(accountId);
      if (selectedIdRef.current === accountId) {
        setMessages(list);
        setMessagesError(null);
      }
    } catch (err) {
      if (selectedIdRef.current === accountId) {
        setMessagesError(messageOf(err, "Could not load messages."));
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unlistenRefresh: UnlistenFn | undefined;
    let unlistenAuth: UnlistenFn | undefined;

    // Subscribe to both events first, then ask for one cycle. The poll task
    // runs at startup before this view mounts, so its `poll-auth-error` can be
    // dropped; this replay surfaces the current auth state on a cold start.
    // `poll_now` is allowed while paused by design.
    void Promise.all([
      listen("mail-refresh", () => {
        // A completed poll clears the attention banner.
        setAuthError(null);
        const accountId = selectedIdRef.current;
        if (accountId != null) void reloadMessages(accountId);
      }),
      listen<PollAuthErrorPayload>("poll-auth-error", (event) => {
        setAuthError(event.payload.message);
      }),
    ]).then(([refresh, auth]) => {
      if (!active) {
        refresh();
        auth();
        return;
      }
      unlistenRefresh = refresh;
      unlistenAuth = auth;
      if (!startupPolled.current) {
        startupPolled.current = true;
        void pollNow().catch(() => {
          // A failed invoke surfaces nothing; the poll emits its own events.
        });
      }
    });

    return () => {
      active = false;
      unlistenRefresh?.();
      unlistenAuth?.();
    };
  }, [reloadMessages]);

  // Switching accounts leaves the reading view for the mail list.
  useEffect(() => {
    setOpenMessageId(null);
  }, [selectedId]);

  // Load the open message's full content and mark it read.
  useEffect(() => {
    if (openMessageId == null) {
      setOpenMessage(null);
      setOpenMessageError(null);
      setOpenMessageLoading(false);
      return;
    }
    let active = true;
    setOpenMessage(null);
    setOpenMessageLoading(true);
    setOpenMessageError(null);
    getMessage(openMessageId)
      .then((full) => {
        if (!active) return;
        setOpenMessage(full);
        // Mark read on open; the list shows it read once the write succeeds.
        void markRead(full.id, true)
          .then(() => {
            setMessages((current) =>
              current.map((item) =>
                item.id === full.id ? { ...item, isRead: true } : item,
              ),
            );
          })
          .catch(() => {
            // A failed mark-read must not hide the message; leave it unread.
          });
      })
      .catch((err) => {
        if (active) setOpenMessageError(messageOf(err, "Could not open the message."));
      })
      .finally(() => {
        if (active) setOpenMessageLoading(false);
      });
    return () => {
      active = false;
    };
  }, [openMessageId]);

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

  const handleRefresh = useCallback(async () => {
    setMessagesError(null);
    try {
      await pollNow();
    } catch (err) {
      setMessagesError(messageOf(err, "Could not refresh mail."));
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

  function requestDeleteMessage(id: number, label: string) {
    setDeleteMessageError(null);
    setPendingDeleteMessage({ id, label });
  }

  function requestDeleteOpenMessage() {
    if (!openMessage) return;
    requestDeleteMessage(openMessage.id, openMessage.subject || openMessage.fromAddress);
  }

  async function confirmDeleteMessage() {
    if (!pendingDeleteMessage) return;
    const { id } = pendingDeleteMessage;
    setDeletingMessage(true);
    setDeleteMessageError(null);
    try {
      await deleteMessage(id);
      setMessages((current) => current.filter((item) => item.id !== id));
      // If the deleted message was open, return to the mail list.
      setOpenMessageId((current) => (current === id ? null : current));
      setPendingDeleteMessage(null);
    } catch (err) {
      setDeleteMessageError(messageOf(err, "Could not delete the message."));
    } finally {
      setDeletingMessage(false);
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
        {selected && openMessageId != null ? (
          <ReadingView
            message={openMessage}
            loading={openMessageLoading}
            error={openMessageError}
            onBack={() => setOpenMessageId(null)}
            onDelete={requestDeleteOpenMessage}
          />
        ) : selected ? (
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
            {authError ? (
              <div
                role="alert"
                className="flex items-start gap-2 border-b bg-destructive/10 px-6 py-3 text-sm text-destructive"
              >
                <Icon icon={shieldWarning} className="mt-0.5 size-4 shrink-0" />
                <div>
                  <p className="font-medium">Mail sync is paused</p>
                  <p className="text-destructive/90">{authError}</p>
                </div>
              </div>
            ) : null}
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-2 px-6 py-3">
                <h2 className="text-sm font-medium">Mail list</h2>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    aria-label="Refresh mail"
                    title="Refresh mail"
                    onClick={() => void handleRefresh()}
                  >
                    <Icon icon={reload} className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setComposeOpen(true)}
                  >
                    <Icon icon={paperPlane} />
                    Compose
                  </Button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {messagesLoading && messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
                    Loading mail...
                  </div>
                ) : messagesError ? (
                  <div className="flex h-full items-center justify-center p-8 text-center">
                    <p role="alert" className="text-sm text-destructive">
                      {messagesError}
                    </p>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center p-8 text-center">
                    <div className="max-w-sm space-y-2">
                      <Icon
                        icon={mail}
                        className="mx-auto size-10 text-muted-foreground"
                      />
                      <p className="text-sm font-medium">Your mail list is empty</p>
                      <p className="text-sm text-muted-foreground">
                        Messages for this account appear here as they arrive.
                        Use Refresh to check now.
                      </p>
                    </div>
                  </div>
                ) : (
                  <ul className="divide-y">
                    {messages.map((message) => (
                      <li
                        key={message.id}
                        className="flex items-start gap-2 py-3 pl-6 pr-3 hover:bg-accent/50"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenMessageId(message.id)}
                          className="flex min-w-0 flex-1 items-start gap-3 text-left"
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "mt-2 size-2 shrink-0 rounded-full",
                              message.isRead ? "bg-transparent" : "bg-primary",
                            )}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-3">
                              <span
                                className={cn(
                                  "truncate text-sm",
                                  message.isRead
                                    ? "text-foreground"
                                    : "font-semibold text-foreground",
                                )}
                              >
                                {message.fromAddress}
                              </span>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {formatReceivedAt(message.receivedAt)}
                              </span>
                            </div>
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={cn(
                                  "truncate text-sm",
                                  message.isRead
                                    ? "text-muted-foreground"
                                    : "text-foreground",
                                )}
                              >
                                {message.subject || "(no subject)"}
                              </span>
                              {message.hasAttachments ? (
                                <Icon
                                  icon={paperclip}
                                  className="size-3.5 shrink-0 text-muted-foreground"
                                  aria-label="Has attachments"
                                />
                              ) : null}
                            </div>
                          </div>
                          {message.isRead ? null : (
                            <span className="sr-only">Unread</span>
                          )}
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8 shrink-0"
                          aria-label="Delete message"
                          title="Delete message"
                          onClick={() =>
                            requestDeleteMessage(
                              message.id,
                              message.subject || message.fromAddress,
                            )
                          }
                        >
                          <Icon icon={trash} className="size-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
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

      <ConfirmDialog
        open={pendingDeleteMessage !== null}
        title="Delete message?"
        description={
          pendingDeleteMessage ? (
            <>
              This permanently deletes{" "}
              <span className="font-medium text-foreground">
                {pendingDeleteMessage.label}
              </span>
              . This cannot be undone.
            </>
          ) : null
        }
        confirmLabel="Delete message"
        busy={deletingMessage}
        error={deleteMessageError}
        onConfirm={() => void confirmDeleteMessage()}
        onCancel={() => {
          if (deletingMessage) return;
          setPendingDeleteMessage(null);
          setDeleteMessageError(null);
        }}
      />

      {selected ? (
        <ComposeDialog
          open={composeOpen}
          accounts={accounts}
          defaultAccountId={selected.id}
          onSent={handleSent}
          onSessionExpired={onSessionExpired}
          onClose={() => setComposeOpen(false)}
        />
      ) : null}
    </div>
  );
}
