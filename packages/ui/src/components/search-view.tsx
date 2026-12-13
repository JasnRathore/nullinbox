import { useEffect, useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useMailClient, type Account, type Label, type MessageSummary } from "@nullinbox/client";

import { MailAvatar } from "./avatar";
import { arrowLeft, paperclip, search } from "../lib/icons";
import { formatListTime, highlightParts, senderName } from "../lib/format";
import { LABEL_CHIP, LABEL_DOT } from "../lib/labels";
import { useIsDesktop } from "../lib/use-media";
import { cn } from "../lib/utils";

type Scope = "all" | "account" | "unread" | "attachments";

interface Result {
  accountId: number;
  message: MessageSummary;
}

interface SearchViewProps {
  accounts: Account[];
  labels: Label[];
  selectedAccountId: number | null;
  /** Opens a hit in the reading pane. */
  onOpen: (message: MessageSummary, accountId: number) => void;
  onBack: () => void;
}

function Highlight({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, query).map((part, index) =>
        part.match ? (
          <mark
            key={index}
            className="rounded-[2px] bg-[var(--nm-tag-yellow-bg)] text-nm-ink"
          >
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

/**
 * Real search over the caller's mail. It loads every account's list once, then
 * filters by the submitted query, the scope chips, and the label and account
 * facets. Every hit carries its mailbox avatar so the account is never a guess.
 * See context.md section 5 and rule 9.
 */
export function SearchView({
  accounts,
  labels,
  selectedAccountId,
  onOpen,
  onBack,
}: SearchViewProps) {
  const client = useMailClient();
  const isDesktop = useIsDesktop();
  const [items, setItems] = useState<Result[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [committed, setCommitted] = useState("");
  const [scope, setScope] = useState<Scope>(isDesktop ? "account" : "all");
  const [labelFacet, setLabelFacet] = useState<number | null>(null);
  const [accountFacet, setAccountFacet] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all(
      accounts.map(async (account) => {
        const list = await client.listMessages(account.id);
        return list.map((message) => ({ accountId: account.id, message }));
      }),
    )
      .then((groups) => {
        if (!active) return;
        setItems(groups.flat().sort((a, b) =>
          b.message.receivedAt.localeCompare(a.message.receivedAt),
        ));
        setError(null);
      })
      .catch((err) => {
        if (active) {
          setError((err as { message?: string })?.message ?? "Could not search mail.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, accounts]);

  const accountsById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  );

  const scopes: { key: Scope; label: string }[] = isDesktop
    ? [
        { key: "all", label: "All mail" },
        { key: "account", label: "This account" },
        { key: "attachments", label: "Attachments" },
      ]
    : [
        { key: "all", label: "All accounts" },
        { key: "unread", label: "Unread" },
        { key: "attachments", label: "Attachments" },
      ];

  const needle = committed.trim().toLowerCase();
  const results = needle
    ? items.filter(({ accountId, message }) => {
        if (scope === "account" && accountId !== selectedAccountId) return false;
        if (scope === "unread" && message.isRead) return false;
        if (scope === "attachments" && !message.hasAttachments) return false;
        if (accountFacet !== null && accountId !== accountFacet) return false;
        if (labelFacet !== null && !(message.labelIds ?? []).includes(labelFacet)) return false;
        return (
          message.fromAddress.toLowerCase().includes(needle) ||
          (message.subject ?? "").toLowerCase().includes(needle)
        );
      })
    : [];

  function submit() {
    setCommitted(query);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-nm-panel">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2.5 md:h-14 md:py-0">
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
        >
          <Icon icon={arrowLeft} className="size-[17px]" />
        </button>
        <div className="relative min-w-0 flex-1">
          <Icon
            icon={search}
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-nm-ink-3"
          />
          <input
            autoFocus
            aria-label="Search mail"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit();
              if (event.key === "Escape") onBack();
            }}
            placeholder="Search mail"
            className="h-9 w-full rounded-lg border border-nm-line-2 bg-nm-field pl-8 pr-3 text-[13.5px] text-nm-ink outline-none placeholder:text-nm-ink-3 focus-visible:border-nm-accent"
          />
        </div>
        <button
          type="button"
          onClick={submit}
          className="h-9 shrink-0 rounded-md bg-nm-btn px-3 text-[13px] font-medium text-nm-btn-ink transition-opacity hover:opacity-90 md:hidden"
        >
          Search
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2.5 md:px-4">
        {scopes.map((option) => (
          <button
            key={option.key}
            type="button"
            aria-pressed={scope === option.key}
            onClick={() => setScope(option.key)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[12px] transition-colors",
              scope === option.key
                ? "border-transparent bg-nm-select font-medium text-nm-ink-strong"
                : "border-nm-line text-nm-ink-2 hover:bg-nm-hover",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <p className="p-8 text-center text-[13.5px] text-nm-ink-2">Loading mail...</p>
        ) : error ? (
          <p role="alert" className="p-8 text-center text-[13.5px] text-destructive">
            {error}
          </p>
        ) : needle.length === 0 ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <p className="max-w-xs text-[13.5px] text-nm-ink-2">
              Type a sender or subject and press Enter to search your mail.
            </p>
          </div>
        ) : results.length === 0 ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <p className="max-w-xs text-[13.5px] text-nm-ink-2">
              No messages match “{committed}”.
            </p>
          </div>
        ) : (
          <>
            <p className="px-4 pt-3 pb-1 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
              {results.length === 1 ? "1 result" : `${results.length} results`}
            </p>
            <ul>
              {results.map(({ accountId, message }) => {
                const account = accountsById.get(accountId);
                return (
                  <li key={`${accountId}:${message.id}`}>
                    <button
                      type="button"
                      onClick={() => onOpen(message, accountId)}
                      className="flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-nm-hover"
                    >
                      <MailAvatar
                        seed={account?.name ?? String(accountId)}
                        className="mt-0.5 size-[18px] text-[8px]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-3">
                          <span
                            className={cn(
                              "truncate text-[13.5px]",
                              message.isRead ? "text-nm-ink" : "font-semibold text-nm-ink-strong",
                            )}
                          >
                            <Highlight text={senderName(message.fromAddress)} query={committed} />
                          </span>
                          <span className="shrink-0 text-[12px] text-nm-ink-3">
                            {formatListTime(message.receivedAt)}
                          </span>
                        </div>
                        <p className="truncate text-[13px] text-nm-ink-2">
                          <Highlight text={message.subject || "(no subject)"} query={committed} />
                        </p>
                        {account ? (
                          <p className="mt-0.5 truncate text-[11.5px] text-nm-ink-3">
                            {account.name}
                            {message.hasAttachments ? (
                              <Icon icon={paperclip} className="ml-1.5 inline size-3" />
                            ) : null}
                          </p>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {labels.length > 0 ? (
          <section aria-label="Labels" className="mt-4 border-t border-nm-line px-4 py-3">
            <h2 className="pb-1.5 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
              Labels
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {labels.map((label) => {
                const on = labelFacet === label.id;
                return (
                  <button
                    key={label.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setLabelFacet(on ? null : label.id)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-[4px] px-1.5 py-[1px] text-[10.5px] leading-[15px] font-semibold transition",
                      on ? LABEL_CHIP[label.color] : "border border-nm-line text-nm-ink-2",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("size-1.5 rounded-full", LABEL_DOT[label.color])}
                    />
                    {label.name}
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {accounts.length > 1 ? (
          <section aria-label="Accounts" className="border-t border-nm-line px-4 py-3">
            <h2 className="pb-1.5 text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
              Accounts
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {accounts.map((account) => {
                const on = accountFacet === account.id;
                return (
                  <button
                    key={account.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setAccountFacet(on ? null : account.id)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full border px-2 py-1 text-[12px] transition-colors",
                      on
                        ? "border-transparent bg-nm-select font-medium text-nm-ink-strong"
                        : "border-nm-line text-nm-ink-2 hover:bg-nm-hover",
                    )}
                  >
                    <MailAvatar seed={account.name} className="size-4 text-[7px]" />
                    {account.name}
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
