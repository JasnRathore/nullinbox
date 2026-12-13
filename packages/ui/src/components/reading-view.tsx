import { Icon } from "@iconify/react";
import type { AttachmentMeta, Label, MessageFull } from "@nullinbox/client";

import { Button } from "./ui/button";
import { arrowLeft, file, trash } from "../lib/icons";
import { LABEL_CHIP } from "../lib/labels";
import { cn } from "../lib/utils";

/** A short local rendering of the stored ISO 8601 timestamp. */
function formatReceivedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** A human byte count, or null when the size is unknown. */
function formatSize(bytes: number | null): string | null {
  if (bytes == null) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}

/** The non-null metadata parts for one attachment, joined for display. */
function attachmentDetails(attachment: AttachmentMeta): string {
  return [
    attachment.contentType,
    attachment.contentDisposition,
    formatSize(attachment.size),
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

interface ReadingViewProps {
  message: MessageFull | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onDelete: () => void;
  /** The labels a message can carry. Absent when the runtime cannot label. */
  labels?: Label[];
  onToggleLabel?: (labelId: number, on: boolean) => void;
  labelError?: string | null;
}

/**
 * A message's full content as a separate view. The HTML body is sanitized
 * before it reaches this view; the native app sanitizes in Rust and the web app
 * sanitizes in its browser store. Plain text is the fallback. Attachments are
 * metadata only. See docs/DESIGN.md decisions 9, 12, and 13.
 */
export function ReadingView({
  message,
  loading,
  error,
  onBack,
  onDelete,
  labels,
  onToggleLabel,
  labelError,
}: ReadingViewProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          aria-label="Back to mail list"
        >
          <Icon icon={arrowLeft} />
          Mail list
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label="Delete message"
          title="Delete message"
          disabled={message === null}
          onClick={onDelete}
        >
          <Icon icon={trash} className="size-4" />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
            Loading message...
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          </div>
        ) : message ? (
          <article className="mx-auto max-w-3xl px-6 py-6">
            <h1 className="text-xl font-semibold tracking-tight">
              {message.subject || "(no subject)"}
            </h1>
            {labels && labels.length > 0 ? (
              <div className="mt-3 space-y-1.5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Labels
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {labels.map((label) => {
                    const on = (message.labelIds ?? []).includes(label.id);
                    if (!onToggleLabel) {
                      if (!on) return null;
                      return (
                        <span
                          key={label.id}
                          className={cn(
                            "rounded-full px-2 py-0.5 text-xs font-medium",
                            LABEL_CHIP[label.color],
                          )}
                        >
                          {label.name}
                        </span>
                      );
                    }
                    return (
                      <button
                        key={label.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => onToggleLabel(label.id, !on)}
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-xs font-medium transition-colors",
                          on
                            ? cn("border-transparent", LABEL_CHIP[label.color])
                            : "border-border text-muted-foreground hover:bg-accent",
                        )}
                      >
                        {label.name}
                      </button>
                    );
                  })}
                </div>
                {labelError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {labelError}
                  </p>
                ) : null}
              </div>
            ) : null}
            <dl className="mt-3 space-y-1 text-sm text-muted-foreground">
              <div className="flex gap-2">
                <dt className="w-12 shrink-0 font-medium">From</dt>
                <dd className="min-w-0 break-words">{message.fromAddress}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-12 shrink-0 font-medium">To</dt>
                <dd className="min-w-0 break-words">{message.toAddress}</dd>
              </div>
              {message.cc ? (
                <div className="flex gap-2">
                  <dt className="w-12 shrink-0 font-medium">Cc</dt>
                  <dd className="min-w-0 break-words">{message.cc}</dd>
                </div>
              ) : null}
              {message.bcc ? (
                <div className="flex gap-2">
                  <dt className="w-12 shrink-0 font-medium">Bcc</dt>
                  <dd className="min-w-0 break-words">{message.bcc}</dd>
                </div>
              ) : null}
              <div className="flex gap-2">
                <dt className="w-12 shrink-0 font-medium">Date</dt>
                <dd className="min-w-0 break-words">
                  {formatReceivedAt(message.receivedAt)}
                </dd>
              </div>
            </dl>

            {message.attachments.length > 0 ? (
              <section className="mt-5 rounded-lg border bg-muted/30 p-3">
                <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {message.attachments.length === 1
                    ? "1 attachment"
                    : `${message.attachments.length} attachments`}
                </h2>
                <ul className="mt-2 space-y-2">
                  {message.attachments.map((attachment) => (
                    <li key={attachment.id} className="flex items-start gap-2">
                      <Icon
                        icon={file}
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {attachment.filename}
                        </p>
                        {attachmentDetails(attachment) ? (
                          <p className="truncate text-xs text-muted-foreground">
                            {attachmentDetails(attachment)}
                          </p>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <div className="mt-6 border-t pt-6">
              {message.bodyHtml ? (
                <div
                  className="max-w-full space-y-3 break-words text-sm leading-relaxed [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_hr]:border-border [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-3 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-3 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_ul]:list-disc [&_ul]:pl-5"
                  // The body is sanitized before it reaches this view. See decision 13.
                  dangerouslySetInnerHTML={{ __html: message.bodyHtml }}
                />
              ) : message.bodyText ? (
                <pre className="max-w-full whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">
                  {message.bodyText}
                </pre>
              ) : (
                <p className="text-sm text-muted-foreground">
                  This message has no content.
                </p>
              )}
            </div>
          </article>
        ) : null}
      </div>
    </div>
  );
}
