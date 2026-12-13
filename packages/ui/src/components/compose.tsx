import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useMailClient, type Account, type CmdError, type SendReceipt } from "@nullinbox/client";

import { chevronDown, close, paperPlane } from "../lib/icons";
import { cn } from "../lib/utils";

interface ComposeViewProps {
  /** The accounts the user can send from. */
  accounts: Account[];
  /** The account selected in the sidebar when compose opens. */
  defaultAccountId: number;
  /** A recipient pre-filled for a reply. */
  initialTo?: string;
  /** A subject pre-filled for a reply. */
  initialSubject?: string;
  /** A body pre-filled when resuming a draft. */
  initialBody?: string;
  /** The draft id when resuming a saved draft, so saves update it in place. */
  draftId?: number;
  /** Called after a successful send, with the provider receipt. */
  onSent: (receipt: SendReceipt) => void;
  /**
   * Called when a send is rejected with `unauthorized` (an expired session), so
   * the shell can return to the login state.
   */
  onSessionExpired: () => void;
  onClose: () => void;
}

/** The compose fields that must survive the authentication switch. */
interface ComposeDraft {
  accountId: number;
  to: string;
  subject: string;
  body: string;
  draftId?: number;
}

/**
 * A draft parked across the authentication switch. A send that returns
 * `unauthorized` means the session expired: the shell swaps compose for the
 * login screen, which unmounts the component and would otherwise drop what the
 * user typed. The draft is parked in module scope so it outlives the auth
 * switch; the next time compose opens it is restored and the user can
 * re-authenticate and retry. Nothing is cleared on the 401 path.
 */
let parkedDraft: ComposeDraft | null = null;

/** Escape the five HTML-significant characters in a plain-text body. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A minimal, safely-escaped HTML version of the plain-text body: blank lines
 * split paragraphs, single newlines become line breaks. The same text is sent
 * as the `text` fallback.
 */
export function bodyToHtml(body: string): string {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function splitRecipients(value: string): string[] {
  return value
    .split(/[,\s;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * The compose pane. Two panes on desktop (sidebar plus composer), full screen on
 * mobile. It sends To, Subject, and a plain-text body as the selected account's
 * address. Sent mail is not stored. On an expired session the shell returns to
 * login and the draft is restored on the next open. See context.md section 5
 * and docs/DESIGN.md decisions 8 and 16.
 */
export function ComposeView({
  accounts,
  defaultAccountId,
  initialTo,
  initialSubject,
  initialBody,
  draftId: initialDraftId,
  onSent,
  onSessionExpired,
  onClose,
}: ComposeViewProps) {
  const client = useMailClient();
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [toField, setToField] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [draftId, setDraftId] = useState<number | undefined>(initialDraftId);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // A parked draft wins; otherwise seed from the reply target, the saved draft,
  // or start empty.
  useEffect(() => {
    const draft = parkedDraft;
    parkedDraft = null;
    if (draft) {
      setAccountId(draft.accountId);
      setRecipients(splitRecipients(draft.to));
      setSubject(draft.subject);
      setBody(draft.body);
      setDraftId(draft.draftId);
      return;
    }
    setAccountId(defaultAccountId);
    setRecipients(initialTo ? splitRecipients(initialTo) : []);
    setSubject(initialSubject ?? "");
    setBody(initialBody ?? "");
    setDraftId(initialDraftId);
    // The seed values are fixed for the lifetime of one compose pane.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave a draft a moment after typing stops. An empty compose is not
  // saved. Closing compose keeps the draft; sending deletes it.
  useEffect(() => {
    if (typeof client.saveDraft !== "function") return;
    const to = recipients.join(", ");
    if (to.trim() === "" && subject.trim() === "" && body.trim() === "") return;
    const timer = window.setTimeout(() => {
      setSaveState("saving");
      client
        .saveDraft?.({
          id: draftId,
          accountId,
          toAddress: to,
          subject,
          bodyText: body,
        })
        .then((saved) => {
          setDraftId(saved.id);
          setSaveState("saved");
        })
        .catch(() => setSaveState("idle"));
    }, 900);
    return () => window.clearTimeout(timer);
  }, [client, accountId, recipients, subject, body, draftId]);

  const sender = accounts.find((account) => account.id === accountId) ?? null;

  function commitToField() {
    const parts = splitRecipients(toField);
    if (parts.length === 0) return;
    setRecipients((current) => Array.from(new Set([...current, ...parts])));
    setToField("");
  }

  function handleToKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === "," || event.key === ";") {
      event.preventDefault();
      commitToField();
    } else if (event.key === "Backspace" && toField.length === 0) {
      setRecipients((current) => current.slice(0, -1));
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const finalRecipients = [...recipients, ...splitRecipients(toField)];
    if (finalRecipients.length === 0) {
      setError("Add at least one recipient.");
      return;
    }
    setError(null);
    setSending(true);
    try {
      const receipt = await client.sendEmail(
        accountId,
        finalRecipients.join(", "),
        subject,
        bodyToHtml(body),
        body,
      );
      // The draft is no longer needed once the message is sent.
      if (draftId !== undefined && typeof client.deleteDraft === "function") {
        await client.deleteDraft(draftId).catch(() => {});
      }
      onSent(receipt);
    } catch (err) {
      const cmdError = err as CmdError;
      if (cmdError?.code === "unauthorized") {
        // Park the draft so re-authenticating does not lose it.
        parkedDraft = {
          accountId,
          to: finalRecipients.join(", "),
          subject,
          body,
          draftId,
        };
        onSessionExpired();
        return;
      }
      setError(cmdError?.message ?? "Could not send the message.");
    } finally {
      setSending(false);
    }
  }

  function handleFormKey(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  }

  const fieldRow =
    "flex items-center gap-3 border-b border-nm-line px-5 py-2 md:px-10";
  const fieldLabel = "w-12 shrink-0 text-[12.5px] text-nm-ink-2";

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={handleFormKey}
      className="flex min-h-0 flex-1 flex-col bg-nm-panel"
    >
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-nm-line px-3">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Minimise"
            title="Minimise"
            disabled
            className="hidden size-8 items-center justify-center rounded-md text-nm-ink-2 opacity-40 md:flex"
          >
            <span className="block h-[1.5px] w-3.5 rounded bg-current" />
          </button>
          <button
            type="button"
            aria-label="Close compose"
            title="Close"
            onClick={onClose}
            disabled={sending}
            className="flex size-8 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:opacity-50"
          >
            <Icon icon={close} className="size-[17px]" />
          </button>
        </div>
        <span className="text-[13.5px] font-semibold text-nm-ink-strong md:hidden">
          New message
        </span>
        <button
          type="submit"
          disabled={sending}
          className="flex h-8 items-center gap-1.5 rounded-md bg-nm-btn px-3 text-[13px] font-medium text-nm-btn-ink transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Icon icon={paperPlane} className="size-4" />
          {sending ? "Sending..." : "Send"}
        </button>
      </header>

      <div className={cn(fieldRow, "md:py-2.5")}>
        <span className={fieldLabel}>From</span>
        <div className="relative min-w-0 flex-1">
          <select
            aria-label="From"
            value={accountId}
            onChange={(event) => setAccountId(Number(event.target.value))}
            disabled={sending}
            className="h-8 w-full appearance-none rounded-md border border-nm-line-2 bg-nm-field pl-2.5 pr-8 text-[13.5px] text-nm-ink outline-none focus-visible:border-nm-accent"
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name} ({account.address})
              </option>
            ))}
          </select>
          <Icon
            icon={chevronDown}
            className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-nm-ink-3"
          />
        </div>
      </div>

      <div className={fieldRow}>
        <span className={fieldLabel}>To</span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {recipients.map((recipient) => (
            <span
              key={recipient}
              className="flex items-center gap-1 rounded-[4px] bg-nm-field px-1.5 py-0.5 text-[12.5px] text-nm-ink"
            >
              {recipient}
              <button
                type="button"
                aria-label={`Remove ${recipient}`}
                onClick={() =>
                  setRecipients((current) => current.filter((item) => item !== recipient))
                }
                className="text-nm-ink-3 hover:text-nm-ink"
              >
                <Icon icon={close} className="size-3" />
              </button>
            </span>
          ))}
          <input
            aria-label="Recipient"
            value={toField}
            onChange={(event) => setToField(event.target.value)}
            onKeyDown={handleToKey}
            onBlur={commitToField}
            disabled={sending}
            placeholder={recipients.length === 0 ? "name@example.com" : ""}
            autoComplete="off"
            spellCheck={false}
            className="h-7 min-w-[8rem] flex-1 bg-transparent text-[13.5px] text-nm-ink outline-none placeholder:text-nm-ink-3"
          />
        </div>
      </div>

      <div className={fieldRow}>
        <label htmlFor="compose-subject" className={fieldLabel}>
          Subject
        </label>
        <input
          id="compose-subject"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          disabled={sending}
          placeholder=""
          autoComplete="off"
          className="h-7 min-w-0 flex-1 bg-transparent text-[13.5px] font-medium text-nm-ink-strong outline-none placeholder:text-nm-ink-3"
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-5 py-4 md:px-10">
        <textarea
          ref={bodyRef}
          aria-label="Message"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          disabled={sending}
          placeholder="Write your message"
          className="min-h-0 flex-1 resize-none bg-transparent text-[15.5px] leading-[1.72] text-nm-ink outline-none placeholder:text-nm-ink-3"
        />
      </div>

      {error ? (
        <p role="alert" className="px-5 pb-2 text-[12.5px] text-destructive md:px-10">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-between border-t border-nm-line px-5 py-2.5 md:px-10">
        <p className="truncate text-[12px] text-nm-ink-3">
          {sender ? `Sending as ${sender.address}` : ""}
          {saveState === "saving"
            ? " · Saving draft..."
            : saveState === "saved"
              ? " · Draft saved"
              : ""}
        </p>
        <span className="hidden text-[12px] text-nm-ink-3 md:block">⌘↵ to send</span>
      </div>
    </form>
  );
}
