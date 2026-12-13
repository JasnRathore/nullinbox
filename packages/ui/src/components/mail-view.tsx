import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import {
  useMailClient,
  type Account,
  type CmdError,
  type Draft,
  type Label,
  type LabelColor,
  type Mailbox as ApiMailbox,
  type MessageFull,
  type MessageSummary,
} from "@nullinbox/client";

import { AccountsSheet } from "./accounts-sheet";
import { AccountSidebar, type LabelFilter, type Mailbox } from "./account-sidebar";
import { MailAvatar } from "./avatar";
import { ComposeView } from "./compose";
import { ConfirmDialog } from "./confirm-dialog";
import { MobileSettings } from "./mobile-settings";
import { ReadingView } from "./reading-view";
import { SearchView } from "./search-view";
import {
  archive,
  chevronDown,
  copy,
  copyCheck,
  file,
  filter as filterIcon,
  inbox,
  mail,
  moreHorizontal,
  paperPlane,
  pencil,
  plus,
  reload,
  search as searchIcon,
  settings as settingsIcon,
  shieldWarning,
  star,
  starFill,
} from "../lib/icons";
import { copyText } from "../lib/clipboard";
import { formatListTime, groupByDay, senderName } from "../lib/format";
import { LABEL_CHIP } from "../lib/labels";
import { useIsDesktop } from "../lib/use-media";
import { MenuDivider, MenuItem, Popover } from "./ui/menu";
import { cn } from "../lib/utils";

function messageOf(error: unknown, fallback: string): string {
  const message = (error as CmdError | undefined)?.message;
  return typeof message === "string" && message.length > 0 ? message : fallback;
}

/** The supporting line under a folder's empty state. */
function emptyHint(mailbox: Mailbox, address: string | null): string {
  switch (mailbox) {
    case "starred":
      return "Star a message to keep it here.";
    case "sent":
      return "Messages you send appear here.";
    case "drafts":
      return "Messages you start and do not send are saved here.";
    case "archive":
      return "Messages you archive appear here.";
    default:
      return address
        ? `Messages sent to ${address} appear here as they arrive.`
        : "Messages for this account appear here as they arrive.";
  }
}

/** Present a stored draft as a list row. The recipient stands in for the sender. */
function draftToSummary(draft: Draft): MessageSummary {
  return {
    id: draft.id,
    accountId: draft.accountId,
    fromAddress: draft.toAddress || "No recipient",
    toAddress: draft.toAddress,
    subject: draft.subject || null,
    receivedAt: draft.updatedAt,
    isRead: true,
    hasAttachments: false,
    isStarred: false,
    mailbox: "inbox",
    labelIds: [],
  };
}

type View = "list" | "message" | "compose" | "search" | "settings";

const MAILBOX_TITLE: Record<Mailbox, string> = {
  inbox: "Inbox",
  starred: "Starred",
  sent: "Sent",
  drafts: "Drafts",
  archive: "Archive",
};

const MAILBOX_ICON: Record<Mailbox, typeof inbox> = {
  inbox,
  starred: star,
  sent: paperPlane,
  drafts: file,
  archive,
};

const MAILBOX_EMPTY: Record<Mailbox, string> = {
  inbox: "Your mail list is empty",
  starred: "No starred mail yet",
  sent: "No sent mail yet",
  drafts: "No drafts yet",
  archive: "Nothing archived yet",
};

/** The mailbox order shown in the mobile rail. */
const MOBILE_MAILBOXES: Mailbox[] = ["inbox", "starred", "sent", "drafts", "archive"];

interface MailViewProps {
  username: string | null;
  isAdmin: boolean;
  onOpenAdmin: () => void;
  onLogout: () => void;
  onSessionExpired: () => void;
}

/**
 * The mail surface: a desktop sidebar plus one content column, or the mobile
 * inbox, search, settings, message, and compose screens. Two panes maximum. See
 * context.md sections 5 and 6 and docs/ARCHITECTURE.md, "Events".
 */
export function MailView({
  username,
  isAdmin,
  onOpenAdmin,
  onLogout,
  onSessionExpired,
}: MailViewProps) {
  const client = useMailClient();
  const isDesktop = useIsDesktop();

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Account | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [sentFrom, setSentFrom] = useState<string | null>(null);

  const [mailbox, setMailbox] = useState<Mailbox>("inbox");
  const [view, setView] = useState<View>("list");
  const [composeSeed, setComposeSeed] = useState<{
    to?: string;
    subject?: string;
    body?: string;
    draftId?: number;
  }>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [headerMenu, setHeaderMenu] = useState(false);

  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftsVersion, setDraftsVersion] = useState(0);
  const [authError, setAuthError] = useState<string | null>(null);

  const labelsAvailable = typeof client.listLabels === "function";
  const [labels, setLabels] = useState<Label[]>([]);
  const [labelFilter, setLabelFilter] = useState<LabelFilter>("all");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [labelActionError, setLabelActionError] = useState<string | null>(null);

  const [openMessageId, setOpenMessageId] = useState<number | null>(null);
  const [openMessage, setOpenMessage] = useState<MessageFull | null>(null);
  const [openMessageLoading, setOpenMessageLoading] = useState(false);
  const [openMessageError, setOpenMessageError] = useState<string | null>(null);

  const [pendingDeleteMessage, setPendingDeleteMessage] = useState<{
    id: number;
    label: string;
  } | null>(null);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [deleteMessageError, setDeleteMessageError] = useState<string | null>(null);

  const selectedIdRef = useRef<number | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  const startupPolled = useRef(false);

  useEffect(() => {
    let active = true;
    client
      .listAccounts()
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
  }, [client]);

  useEffect(() => {
    if (typeof client.listLabels !== "function") return;
    let active = true;
    client
      .listLabels()
      .then((list) => {
        if (active) {
          setLabels(list);
          setLabelError(null);
        }
      })
      .catch((err) => {
        if (active) setLabelError(messageOf(err, "Could not load labels."));
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    if (!sentFrom) return;
    const timer = window.setTimeout(() => setSentFrom(null), 5000);
    return () => window.clearTimeout(timer);
  }, [sentFrom]);

  useEffect(() => {
    if (selectedId == null) {
      setMessages([]);
      setDrafts([]);
      setMessagesError(null);
      return;
    }
    let active = true;
    setMessages([]);
    setMessagesError(null);

    if (mailbox === "drafts") {
      if (typeof client.listDrafts !== "function") {
        setDrafts([]);
        return;
      }
      setMessagesLoading(true);
      client
        .listDrafts()
        .then((list) => {
          if (active) setDrafts(list);
        })
        .catch((err) => {
          if (active) setMessagesError(messageOf(err, "Could not load drafts."));
        })
        .finally(() => {
          if (active) setMessagesLoading(false);
        });
      return () => {
        active = false;
      };
    }

    setMessagesLoading(true);
    client
      .listMessages(selectedId, mailbox as ApiMailbox)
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
  }, [client, selectedId, mailbox, draftsVersion]);

  const reloadMessages = useCallback(
    async (accountId: number) => {
      try {
        if (mailbox === "drafts") {
          if (typeof client.listDrafts !== "function") return;
          const list = await client.listDrafts();
          if (selectedIdRef.current === accountId) setDrafts(list);
          return;
        }
        const list = await client.listMessages(accountId, mailbox as ApiMailbox);
        if (selectedIdRef.current === accountId) {
          setMessages(list);
          setMessagesError(null);
        }
      } catch (err) {
        if (selectedIdRef.current === accountId) {
          setMessagesError(messageOf(err, "Could not load messages."));
        }
      }
    },
    [client, mailbox],
  );

  useEffect(() => {
    const offRefresh = client.onMailRefresh(() => {
      setAuthError(null);
      const accountId = selectedIdRef.current;
      if (accountId != null) void reloadMessages(accountId);
    });
    const offAuth = client.onPollAuthError((payload) => {
      setAuthError(payload.message);
    });

    if (!startupPolled.current) {
      startupPolled.current = true;
      void client.pollNow().catch(() => {});
    }

    return () => {
      offRefresh();
      offAuth();
    };
  }, [client, reloadMessages]);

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
    client
      .getMessage(openMessageId)
      .then((full) => {
        if (!active) return;
        setOpenMessage(full);
        void client
          .markRead(full.id, true)
          .then(() => {
            setMessages((current) =>
              current.map((item) => (item.id === full.id ? { ...item, isRead: true } : item)),
            );
          })
          .catch(() => {});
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
  }, [client, openMessageId]);

  // ⌘K / Ctrl-K opens search, from any screen.
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setView("search");
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  const handleAdd = useCallback(async () => {
    setError(null);
    setAdding(true);
    try {
      const account = await client.addAccount();
      setAccounts((current) => [...current, account]);
      setSelectedId(account.id);
      setSheetOpen(false);
      setView("list");
    } catch (err) {
      setError(messageOf(err, "Could not add an account."));
    } finally {
      setAdding(false);
    }
  }, [client]);

  const handleRefresh = useCallback(async () => {
    setMessagesError(null);
    try {
      await client.pollNow();
    } catch (err) {
      setMessagesError(messageOf(err, "Could not refresh mail."));
    }
  }, [client]);

  const handleCreateLabel = useCallback(
    async (name: string, color: LabelColor): Promise<boolean> => {
      if (typeof client.createLabel !== "function") return false;
      setLabelError(null);
      try {
        const label = await client.createLabel(name, color);
        setLabels((current) => [...current, label]);
        return true;
      } catch (err) {
        setLabelError(messageOf(err, "Could not create the label."));
        return false;
      }
    },
    [client],
  );

  const handleDeleteLabel = useCallback(
    async (id: number) => {
      if (typeof client.deleteLabel !== "function") return;
      setLabelError(null);
      try {
        await client.deleteLabel(id);
        setLabels((current) => current.filter((label) => label.id !== id));
        setLabelFilter((current) => (current === id ? "all" : current));
        setMessages((current) =>
          current.map((message) => ({
            ...message,
            labelIds: (message.labelIds ?? []).filter((labelId) => labelId !== id),
          })),
        );
        setOpenMessage((current) =>
          current === null
            ? current
            : {
                ...current,
                labelIds: (current.labelIds ?? []).filter((labelId) => labelId !== id),
              },
        );
      } catch (err) {
        setLabelError(messageOf(err, "Could not delete the label."));
      }
    },
    [client],
  );

  const handleToggleLabel = useCallback(
    async (labelId: number, on: boolean) => {
      if (typeof client.setMessageLabel !== "function" || openMessage === null) return;
      const messageId = openMessage.id;
      const previous = openMessage.labelIds ?? [];
      const next = on
        ? [...new Set([...previous, labelId])]
        : previous.filter((existing) => existing !== labelId);

      setLabelActionError(null);
      setOpenMessage((current) =>
        current !== null && current.id === messageId ? { ...current, labelIds: next } : current,
      );
      setMessages((current) =>
        current.map((message) =>
          message.id === messageId ? { ...message, labelIds: next } : message,
        ),
      );

      try {
        await client.setMessageLabel(messageId, labelId, on);
      } catch (err) {
        setOpenMessage((current) =>
          current !== null && current.id === messageId
            ? { ...current, labelIds: previous }
            : current,
        );
        setMessages((current) =>
          current.map((message) =>
            message.id === messageId ? { ...message, labelIds: previous } : message,
          ),
        );
        setLabelActionError(messageOf(err, "Could not update the label."));
      }
    },
    [client, openMessage],
  );

  function showMessage(messageId: number) {
    if (mailbox === "drafts") {
      const draft = drafts.find((item) => item.id === messageId);
      if (draft) openDraft(draft);
      return;
    }
    setOpenMessageId(messageId);
    setView("message");
  }

  function openDraft(draft: Draft) {
    setComposeSeed({
      to: draft.toAddress,
      subject: draft.subject,
      body: draft.bodyText,
      draftId: draft.id,
    });
    setView("compose");
  }

  async function toggleStar() {
    if (!openMessage || typeof client.setStarred !== "function") return;
    const id = openMessage.id;
    const next = !openMessage.isStarred;
    setOpenMessage((current) =>
      current !== null && current.id === id ? { ...current, isStarred: next } : current,
    );
    setMessages((current) =>
      current.map((item) => (item.id === id ? { ...item, isStarred: next } : item)),
    );
    if (mailbox === "starred" && !next) {
      // Unstarring inside Starred removes the row.
      setMessages((current) => current.filter((item) => item.id !== id));
    }
    try {
      await client.setStarred(id, next);
    } catch (err) {
      setOpenMessage((current) =>
        current !== null && current.id === id ? { ...current, isStarred: !next } : current,
      );
      setLabelActionError(messageOf(err, "Could not update the star."));
    }
  }

  async function toggleArchive() {
    if (!openMessage || typeof client.setArchived !== "function") return;
    const id = openMessage.id;
    const wasArchived = openMessage.mailbox === "archive";
    const next = !wasArchived;
    setOpenMessage((current) =>
      current !== null && current.id === id
        ? { ...current, mailbox: next ? "archive" : "inbox" }
        : current,
    );
    // Archiving leaves the current folder; unarchiving returns it to inbox.
    setMessages((current) => current.filter((item) => item.id !== id));
    setOpenMessageId(null);
    setView("list");
    try {
      await client.setArchived(id, next);
    } catch (err) {
      setMessagesError(messageOf(err, "Could not move the message."));
      void reloadMessages(id);
    }
  }

  function switchAccount(id: number) {
    setSelectedId(id);
    setSheetOpen(false);
    setOpenMessageId(null);
    setView("list");
  }

  function changeMailbox(next: Mailbox) {
    setMailbox(next);
    setOpenMessageId(null);
    setView("list");
  }

  function openCompose(seed: { to?: string; subject?: string; body?: string; draftId?: number } = {}) {
    setComposeSeed(seed);
    setView("compose");
  }

  function startReply(message: MessageFull) {
    const subject = message.subject ?? "";
    openCompose({
      to: message.fromAddress,
      subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`.trim(),
    });
  }

  function handleSent() {
    const account = accounts.find((item) => item.id === selectedId);
    setSentFrom(account?.address ?? null);
    setOpenMessageId(null);
    setView("list");
    setDraftsVersion((version) => version + 1);
    void reloadMessages(selectedId ?? 0);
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
      await client.deleteAccount(pendingDelete.id);
      const remaining = accounts.filter((a) => a.id !== pendingDelete.id);
      setAccounts(remaining);
      if (selectedId === pendingDelete.id) setSelectedId(remaining[0]?.id ?? null);
      setPendingDelete(null);
      setSheetOpen(false);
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
      await client.deleteMessage(id);
      setMessages((current) => current.filter((item) => item.id !== id));
      setOpenMessageId((current) => (current === id ? null : current));
      if (view === "message") setView("list");
      setPendingDeleteMessage(null);
    } catch (err) {
      setDeleteMessageError(messageOf(err, "Could not delete the message."));
    } finally {
      setDeletingMessage(false);
    }
  }

  const selected = accounts.find((account) => account.id === selectedId) ?? null;
  const unreadCount = messages.filter((message) => !message.isRead).length;
  const labelsById = useMemo(
    () => new Map(labels.map((label) => [label.id, label])),
    [labels],
  );
  const listedMessages = useMemo<MessageSummary[]>(() => {
    if (mailbox !== "drafts") return messages;
    const scoped =
      selectedId == null ? drafts : drafts.filter((draft) => draft.accountId === selectedId);
    return scoped.map(draftToSummary);
  }, [mailbox, messages, drafts, selectedId]);
  const visibleMessages = useMemo(() => {
    if (mailbox !== "inbox") return listedMessages;
    return listedMessages.filter((message) => {
      if (labelFilter === "all") return true;
      if (labelFilter === "unread") return !message.isRead;
      return (message.labelIds ?? []).includes(labelFilter);
    });
  }, [mailbox, listedMessages, labelFilter]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-nm-bg text-[13.5px] text-nm-ink-2">
        Loading accounts...
      </div>
    );
  }

  const showTabs = !isDesktop && view !== "message" && view !== "compose";

  return (
    <div className="flex h-full min-h-0 bg-nm-panel text-nm-ink">
      <AccountSidebar
        username={username}
        isAdmin={isAdmin}
        accounts={accounts}
        selectedId={selectedId}
        mailbox={mailbox}
        unreadCount={mailbox === "inbox" ? unreadCount : 0}
        adding={adding}
        error={error}
        labels={labels}
        labelsAvailable={labelsAvailable}
        labelFilter={labelFilter}
        onSelect={switchAccount}
        onMailboxChange={changeMailbox}
        onFilterChange={(next) => {
          setLabelFilter(next);
          setMailbox("inbox");
          setOpenMessageId(null);
          setView("list");
        }}
        onCompose={() => openCompose()}
        onAdd={() => void handleAdd()}
        onDelete={requestDelete}
        onCreateLabel={handleCreateLabel}
        onDeleteLabel={(id) => void handleDeleteLabel(id)}
        labelError={labelError}
        onOpenAdmin={onOpenAdmin}
        onLogout={onLogout}
      />

      <section className="relative flex min-w-0 flex-1 flex-col">
        {view === "message" ? (
          <ReadingView
            message={openMessage}
            loading={openMessageLoading}
            error={openMessageError}
            onBack={() => {
              setOpenMessageId(null);
              setView("list");
            }}
            onDelete={requestDeleteOpenMessage}
            onReply={startReply}
            onToggleStar={typeof client.setStarred === "function" ? () => void toggleStar() : undefined}
            onArchive={
              typeof client.setArchived === "function" ? () => void toggleArchive() : undefined
            }
            labels={labelsAvailable ? labels : undefined}
            onToggleLabel={
              labelsAvailable ? (labelId, on) => void handleToggleLabel(labelId, on) : undefined
            }
            labelError={labelActionError}
          />
        ) : view === "compose" ? (
          <ComposeView
            accounts={accounts}
            defaultAccountId={selected?.id ?? accounts[0]?.id ?? 0}
            initialTo={composeSeed.to}
            initialSubject={composeSeed.subject}
            initialBody={composeSeed.body}
            draftId={composeSeed.draftId}
            onSent={handleSent}
            onSessionExpired={onSessionExpired}
            onClose={() => {
              setView("list");
              setComposeSeed({});
              setDraftsVersion((version) => version + 1);
            }}
          />
        ) : view === "search" ? (
          <SearchView
            accounts={accounts}
            labels={labels}
            selectedAccountId={selectedId}
            onBack={() => setView("list")}
            onOpen={(message, accountId) => {
              if (accountId !== selectedId) setSelectedId(accountId);
              showMessage(message.id);
            }}
          />
        ) : view === "settings" ? (
          <MobileSettings
            username={username}
            accounts={accounts}
            selectedId={selectedId}
            adding={adding}
            isAdmin={isAdmin}
            onSelect={switchAccount}
            onAdd={() => void handleAdd()}
            onDelete={requestDelete}
            onOpenAdmin={onOpenAdmin}
            onLogout={onLogout}
            onBack={() => setView("list")}
          />
        ) : accounts.length === 0 ? (
          <NoAccounts
            adding={adding}
            error={error}
            onAdd={() => void handleAdd()}
          />
        ) : isDesktop ? (
          <>
            <header className="flex h-14 shrink-0 items-center justify-between border-b border-nm-line px-3">
              <div className="flex items-center gap-2 pl-1">
                <Icon
                  icon={MAILBOX_ICON[mailbox]}
                  className="size-4 text-nm-ink-2"
                />
                <h1 className="text-[15px] font-semibold text-nm-ink-strong">
                  {MAILBOX_TITLE[mailbox]}
                </h1>
                <CopyAddressButton address={selected?.address ?? null} />
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setView("search")}
                  className="flex h-8 items-center gap-2 rounded-md border border-nm-line-2 px-2.5 text-[13px] text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
                >
                  <Icon icon={searchIcon} className="size-4" />
                  Search mail
                  <kbd className="rounded border border-nm-line-2 px-1 text-[10.5px] text-nm-ink-3">
                    ⌘K
                  </kbd>
                </button>
                <button
                  type="button"
                  aria-label="Filter unread"
                  title="Filter unread"
                  aria-pressed={labelFilter === "unread"}
                  onClick={() =>
                    setLabelFilter((current) => (current === "unread" ? "all" : "unread"))
                  }
                  className={cn(
                    "flex size-8 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink",
                    labelFilter === "unread" && "bg-nm-select text-nm-ink-strong",
                  )}
                >
                  <Icon icon={filterIcon} className="size-4" />
                </button>
                <div className="relative">
                  <button
                    type="button"
                    aria-label="More"
                    title="More"
                    aria-haspopup="menu"
                    aria-expanded={headerMenu}
                    onClick={() => setHeaderMenu((open) => !open)}
                    className="flex size-8 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
                  >
                    <Icon icon={moreHorizontal} className="size-4" />
                  </button>
                  <Popover open={headerMenu} onClose={() => setHeaderMenu(false)}>
                    <MenuItem
                      icon={pencil}
                      onSelect={() => {
                        setHeaderMenu(false);
                        openCompose();
                      }}
                    >
                      Compose
                    </MenuItem>
                    <MenuItem
                      icon={reload}
                      onSelect={() => {
                        setHeaderMenu(false);
                        void handleRefresh();
                      }}
                    >
                      Refresh mail
                    </MenuItem>
                    <MenuDivider />
                    <MenuItem
                      icon={plus}
                      onSelect={() => {
                        setHeaderMenu(false);
                        void handleAdd();
                      }}
                    >
                      Add account
                    </MenuItem>
                  </Popover>
                </div>
              </div>
            </header>
            {sentFrom ? (
              <p
                role="status"
                className="border-b border-nm-line px-3 py-1.5 text-[12.5px] text-nm-ink-2"
              >
                Message sent from {sentFrom}.
              </p>
            ) : null}
            {authError ? <SyncBanner message={authError} /> : null}
            <MailList
              mailbox={mailbox}
              address={selected?.address ?? null}
              messages={visibleMessages}
              loading={messagesLoading && messages.length === 0}
              error={messagesError}
              emptyLabel={
                labelFilter === "unread"
                  ? "No unread mail"
                  : typeof labelFilter === "number"
                    ? "No messages with this label"
                    : MAILBOX_EMPTY[mailbox]
              }
              labelsById={labelsById}
              onOpen={showMessage}
            />
          </>
        ) : (
          <MobileInbox
            mailbox={mailbox}
            selected={selected}
            unreadCount={unreadCount}
            messages={visibleMessages}
            loading={messagesLoading && messages.length === 0}
            error={messagesError}
            authError={authError}
            sentFrom={sentFrom}
            labelsById={labelsById}
            emptyLabel={
              labelFilter === "unread"
                ? "No unread mail"
                : typeof labelFilter === "number"
                  ? "No messages with this label"
                  : MAILBOX_EMPTY[mailbox]
            }
            onOpen={showMessage}
            onCompose={() => openCompose()}
            onOpenAccounts={() => setSheetOpen(true)}
            onOpenSearch={() => setView("search")}
            onMailboxChange={changeMailbox}
          />
        )}

        {showTabs ? (
          <nav
            aria-label="Sections"
            className="flex h-20 shrink-0 items-stretch justify-around border-t border-nm-line bg-nm-panel pb-4"
          >
            <TabButton
              label="Inbox"
              icon={inbox}
              active={view === "list"}
              onClick={() => {
                setMailbox("inbox");
                setView("list");
              }}
            />
            <TabButton
              label="Search"
              icon={searchIcon}
              active={view === "search"}
              onClick={() => setView("search")}
            />
            <TabButton
              label="Settings"
              icon={settingsIcon}
              active={view === "settings"}
              onClick={() => setView("settings")}
            />
          </nav>
        ) : null}
      </section>

      {!isDesktop ? (
        <AccountsSheet
          open={sheetOpen}
          accounts={accounts}
          selectedId={selectedId}
          onSelect={switchAccount}
          onAdd={() => void handleAdd()}
          onManage={() => {
            setSheetOpen(false);
            setView("settings");
          }}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete account?"
        description={
          pendingDelete ? (
            <>
              This permanently deletes{" "}
              <span className="font-medium text-nm-ink-strong">{pendingDelete.address}</span> and
              its messages. This cannot be undone.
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
              <span className="font-medium text-nm-ink-strong">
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
    </div>
  );
}

/** A quiet button that copies the current account's address to the clipboard. */
function CopyAddressButton({ address }: { address: string | null }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!address) return null;

  return (
    <button
      type="button"
      aria-label={`Copy ${address}`}
      title={copied ? "Copied" : `Copy ${address}`}
      onClick={() => {
        void copyText(address).then((ok) => {
          if (ok) setCopied(true);
        });
      }}
      className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] text-nm-ink-3 transition-colors hover:bg-nm-hover hover:text-nm-ink"
    >
      <Icon icon={copied ? copyCheck : copy} className="size-3.5" />
      {copied ? <span>Copied</span> : null}
    </button>
  );
}

/** The horizontal sync-paused banner. */
function SyncBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-nm-line bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive"
    >
      <Icon icon={shieldWarning} className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-medium">Mail sync is paused</p>
        <p>{message}</p>
      </div>
    </div>
  );
}

/** The empty state shown before the first account is minted. */
function NoAccounts({
  adding,
  error,
  onAdd,
}: {
  adding: boolean;
  error: string | null;
  onAdd: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-sm space-y-3 text-center">
        <Icon icon={mail} className="mx-auto size-8 text-nm-ink-3" />
        <h1 className="text-[19px] font-semibold text-nm-ink-strong">No accounts yet</h1>
        <p className="text-[13.5px] text-nm-ink-2">
          Add an account to mint an address like{" "}
          <span className="font-medium text-nm-ink">jazz-hornet-42@example.com</span> and start
          your mail list.
        </p>
        <button
          type="button"
          onClick={onAdd}
          disabled={adding}
          className="inline-flex h-9 items-center gap-2 rounded-md bg-nm-btn px-4 text-[13px] font-medium text-nm-btn-ink transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Icon icon={plus} className="size-4" />
          {adding ? "Minting..." : "Add account"}
        </button>
        {error ? (
          <p role="alert" className="text-[12.5px] text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

interface ListProps {
  mailbox: Mailbox;
  address: string | null;
  messages: MessageSummary[];
  loading: boolean;
  error: string | null;
  emptyLabel: string;
  labelsById: Map<number, Label>;
  onOpen: (id: number) => void;
}

/** The desktop list: grid rows grouped under day headers. */
function MailList({
  mailbox,
  address,
  messages,
  loading,
  error,
  emptyLabel,
  labelsById,
  onOpen,
}: ListProps) {
  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-[13.5px] text-nm-ink-2">
        Loading mail...
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        <p role="alert" className="text-[13.5px] text-destructive">
          {error}
        </p>
      </div>
    );
  }
  if (messages.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        <div className="max-w-sm space-y-2">
          <Icon icon={mail} className="mx-auto size-8 text-nm-ink-3" />
          <p className="text-[13.5px] font-medium text-nm-ink-strong">{emptyLabel}</p>
          <p className="text-[13px] text-nm-ink-2">
            {emptyHint(mailbox, address)}
          </p>
        </div>
      </div>
    );
  }

  const groups = groupByDay(messages);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      {groups.map((group) => (
        <section key={group.key}>
          <h2 className="px-2 pt-4 pb-1 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
            {group.label}
          </h2>
          <ul>
            {group.items.map((message) => {
              const firstLabel = (message.labelIds ?? [])
                .map((id) => labelsById.get(id))
                .find((label): label is Label => Boolean(label));
              return (
                <li key={message.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(message.id)}
                    className="grid h-11 w-full grid-cols-[16px_200px_1fr_96px_72px] items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-nm-hover"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "size-[7px] rounded-full",
                        message.isRead ? "bg-transparent" : "bg-nm-accent",
                      )}
                    />
                    <span
                      className={cn(
                        "truncate text-[13.5px]",
                        message.isRead ? "text-nm-ink" : "font-medium text-nm-ink-strong",
                      )}
                    >
                      {mailbox === "sent"
                        ? `To: ${senderName(message.toAddress || message.fromAddress)}`
                        : senderName(message.fromAddress)}
                    </span>
                    <span
                      className={cn(
                        "flex min-w-0 items-center gap-1.5 truncate text-[13.5px]",
                        message.isRead ? "text-nm-ink-2" : "text-nm-ink",
                      )}
                    >
                      {message.isStarred ? (
                        <Icon
                          icon={starFill}
                          aria-label="Starred"
                          className="size-3.5 shrink-0 text-nm-accent"
                        />
                      ) : null}
                      <span className="truncate">{message.subject || "(no subject)"}</span>
                      {firstLabel ? (
                        <span
                          className={cn(
                            "shrink-0 rounded-[4px] px-1.5 py-[1px] text-[10.5px] leading-[15px] font-semibold",
                            LABEL_CHIP[firstLabel.color],
                          )}
                        >
                          {firstLabel.name}
                        </span>
                      ) : null}
                    </span>
                    <span className="truncate text-right text-[12px] text-nm-ink-3">
                      {formatListTime(message.receivedAt)}
                    </span>
                    {message.isRead ? null : <span className="sr-only">Unread</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

interface MobileListProps {
  mailbox: Mailbox;
  selected: Account | null;
  unreadCount: number;
  messages: MessageSummary[];
  loading: boolean;
  error: string | null;
  authError: string | null;
  sentFrom: string | null;
  emptyLabel: string;
  labelsById: Map<number, Label>;
  onOpen: (id: number) => void;
  onCompose: () => void;
  onOpenAccounts: () => void;
  onOpenSearch: () => void;
  onMailboxChange: (mailbox: Mailbox) => void;
}

/** The mobile inbox: large title, account pill, search field, rows. */
function MobileInbox({
  mailbox,
  selected,
  messages,
  loading,
  error,
  authError,
  sentFrom,
  emptyLabel,
  labelsById,
  onOpen,
  onCompose,
  onOpenAccounts,
  onOpenSearch,
  onMailboxChange,
}: MobileListProps) {
  const groups = groupByDay(messages);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2">
        <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-nm-ink-strong">
          {MAILBOX_TITLE[mailbox]}
        </h1>
        <button
          type="button"
          aria-label="Compose"
          title="Compose"
          onClick={onCompose}
          className="flex size-9 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
        >
          <Icon icon={pencil} className="size-5" />
        </button>
      </div>

      {selected ? (
        <div className="flex shrink-0 items-center gap-1.5 px-4 pb-2">
          <button
            type="button"
            onClick={onOpenAccounts}
            className="flex h-7 items-center gap-2 rounded-full border border-nm-line-2 px-2 text-[12.5px] font-medium text-nm-ink-strong"
          >
            <MailAvatar seed={selected.name} className="size-5 text-[8px]" />
            <span className="max-w-[10rem] truncate">{selected.name}</span>
            <Icon icon={chevronDown} className="size-3.5 text-nm-ink-3" />
          </button>
          <CopyAddressButton address={selected.address} />
        </div>
      ) : null}

      <div className="shrink-0 px-4 pb-2">
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex h-10 w-full items-center gap-2 rounded-[10px] bg-nm-bg px-3 text-[14px] text-nm-ink-3"
        >
          <Icon icon={searchIcon} className="size-4" />
          Search mail
        </button>
      </div>

      <div className="flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-2">
        {MOBILE_MAILBOXES.map((item) => {
          const active = mailbox === item;
          return (
            <button
              key={item}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onMailboxChange(item)}
              className={cn(
                "flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors",
                active
                  ? "bg-nm-select font-medium text-nm-ink-strong"
                  : "text-nm-ink-2 hover:bg-nm-hover",
              )}
            >
              <Icon
                icon={MAILBOX_ICON[item]}
                className={cn("size-3.5", active ? "text-nm-ink-strong" : "text-nm-ink-3")}
              />
              {MAILBOX_TITLE[item]}
            </button>
          );
        })}
      </div>

      {sentFrom ? (
        <p role="status" className="px-4 py-1.5 text-[12.5px] text-nm-ink-2">
          Message sent from {sentFrom}.
        </p>
      ) : null}
      {authError ? <SyncBanner message={authError} /> : null}

      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {loading ? (
          <p className="p-8 text-center text-[13.5px] text-nm-ink-2">Loading mail...</p>
        ) : error ? (
          <p role="alert" className="p-8 text-center text-[13.5px] text-destructive">
            {error}
          </p>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <div className="space-y-1.5">
              <p className="text-[13.5px] font-medium text-nm-ink-strong">{emptyLabel}</p>
              <p className="text-[13px] text-nm-ink-2">
                {emptyHint(mailbox, selected?.address ?? null)}
              </p>
            </div>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.key}>
              <h2 className="px-4 pt-3 pb-1 text-[11.5px] font-semibold text-nm-ink-3">
                {group.label}
              </h2>
              <ul>
                {group.items.map((message) => {
                  const firstLabel = (message.labelIds ?? [])
                    .map((id) => labelsById.get(id))
                    .find((label): label is Label => Boolean(label));
                  return (
                    <li key={message.id}>
                      <button
                        type="button"
                        onClick={() => onOpen(message.id)}
                        className="flex w-full items-start gap-2.5 px-4 py-2 text-left transition-colors active:bg-nm-hover"
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "mt-1.5 size-[7px] shrink-0 rounded-full",
                            message.isRead ? "bg-transparent" : "bg-nm-accent",
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              className={cn(
                                "truncate text-[14.5px] text-nm-ink",
                                !message.isRead && "font-semibold text-nm-ink-strong",
                              )}
                            >
                              {mailbox === "sent"
                                ? `To: ${senderName(message.toAddress || message.fromAddress)}`
                                : senderName(message.fromAddress)}
                            </span>
                            <span className="shrink-0 text-[12px] text-nm-ink-3">
                              {formatListTime(message.receivedAt)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {message.isStarred ? (
                              <Icon
                                icon={starFill}
                                aria-label="Starred"
                                className="size-3.5 shrink-0 text-nm-accent"
                              />
                            ) : null}
                            <span className="truncate text-[13.5px] text-nm-ink-2">
                              {message.subject || "(no subject)"}
                            </span>
                            {firstLabel ? (
                              <span
                                className={cn(
                                  "shrink-0 rounded-[4px] px-1.5 py-[1px] text-[10.5px] leading-[15px] font-semibold",
                                  LABEL_CHIP[firstLabel.color],
                                )}
                              >
                                {firstLabel.name}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

/** One bottom-tab target. */
function TabButton({
  label,
  icon,
  active,
  onClick,
}: {
  label: string;
  icon: typeof inbox;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-1 pt-2 text-[10.5px] transition-colors",
        active ? "text-nm-ink-strong" : "text-nm-ink-3",
      )}
    >
      <Icon icon={icon} className="size-[23px]" />
      {label}
    </button>
  );
}
