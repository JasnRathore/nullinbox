import { useEffect, useState, type FormEvent } from "react";
import { Icon } from "@iconify/react";
import {
  useMailClient,
  type Account,
  type CmdError,
  type SendReceipt,
} from "@nullinbox/client";

import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { close, paperPlane } from "../lib/icons";

interface ComposeDialogProps {
  open: boolean;
  /** The accounts the user can send from. */
  accounts: Account[];
  /** The account selected in the sidebar when compose opens. */
  defaultAccountId: number;
  /** Called after a successful send, with the provider receipt. */
  onSent: (receipt: SendReceipt) => void;
  /**
   * Called when a send is rejected with `unauthorized` (an expired session), so
   * the shell can return to the documented login state.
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
}

/**
 * A draft parked across the authentication switch. A send that returns
 * `unauthorized` means the session expired: the shell swaps this dialog for the
 * login screen, which unmounts the component and would otherwise drop what the
 * user typed. The draft is parked here, in module scope, so it outlives the
 * component tree the auth switch replaces; the next time compose opens it is
 * restored and the user can re-authenticate and retry. Nothing is cleared on
 * the 401 path.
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

/**
 * The compose dialog. Opened from the mail surface, it picks the sending
 * account and sends To, Subject, and a plain-text body as the selected
 * account's address. Sent mail is not stored. On an expired session the shell
 * returns to login and the draft is restored on the next open, so nothing typed
 * is lost. See docs/DESIGN.md decisions 8 and 16.
 */
export function ComposeDialog({
  open,
  accounts,
  defaultAccountId,
  onSent,
  onSessionExpired,
  onClose,
}: ComposeDialogProps) {
  const client = useMailClient();
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each open starts a fresh message, unless a draft was parked when the
  // session expired; that draft is restored so the user can retry.
  useEffect(() => {
    if (!open) return;
    const draft = parkedDraft;
    parkedDraft = null;
    setAccountId(draft?.accountId ?? defaultAccountId);
    setTo(draft?.to ?? "");
    setSubject(draft?.subject ?? "");
    setBody(draft?.body ?? "");
    setError(null);
  }, [open, defaultAccountId]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !sending) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, sending, onClose]);

  if (!open) return null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSending(true);
    try {
      const receipt = await client.sendEmail(
        accountId,
        to,
        subject,
        bodyToHtml(body),
        body,
      );
      onSent(receipt);
    } catch (err) {
      const cmdError = err as CmdError;
      if (cmdError?.code === "unauthorized") {
        // The session expired. Park the draft so re-authenticating does not
        // lose it, then return the shell to the login state. The user reopens
        // compose after logging in and the draft is already there to retry.
        parkedDraft = { accountId, to, subject, body };
        onSessionExpired();
        return;
      }
      setError(cmdError?.message ?? "Could not send the message.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !sending) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="compose-dialog-title"
        className="flex max-h-full w-full max-w-lg flex-col rounded-xl border bg-background p-6 shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2
            id="compose-dialog-title"
            className="flex items-center gap-2 text-lg font-semibold"
          >
            <Icon icon={paperPlane} className="size-5 text-primary" />
            New message
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Close compose"
            title="Close"
            onClick={onClose}
            disabled={sending}
          >
            <Icon icon={close} className="size-4" />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 flex min-h-0 flex-col gap-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="compose-from">From</Label>
            <select
              id="compose-from"
              className="border-input dark:bg-input/30 h-9 w-full rounded-md border bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              value={accountId}
              onChange={(event) => setAccountId(Number(event.target.value))}
              disabled={sending}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} ({account.address})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="compose-to">To</Label>
            <Input
              id="compose-to"
              name="compose-to"
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="friend@example.com"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              disabled={sending}
              autoFocus
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="compose-subject">Subject</Label>
            <Input
              id="compose-subject"
              name="compose-subject"
              type="text"
              autoComplete="off"
              placeholder="Subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              disabled={sending}
            />
          </div>

          <div className="flex min-h-0 flex-col gap-2">
            <Label htmlFor="compose-body">Message</Label>
            <Textarea
              id="compose-body"
              name="compose-body"
              placeholder="Write your message"
              className="min-h-40 resize-y"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              disabled={sending}
            />
          </div>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <div className="mt-1 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={sending}>
              Cancel
            </Button>
            <Button type="submit" disabled={sending}>
              <Icon icon={paperPlane} />
              {sending ? "Sending..." : "Send"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
