import { useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import type { AttachmentMeta, Label, MessageFull } from "@nullinbox/client";

import { MailAvatar } from "./avatar";
import { MenuDivider, MenuItem, Popover } from "./ui/menu";
import { arrowLeft, archive, archiveRestore, check, file, paperPlane, star, starFill, tag, trash } from "../lib/icons";
import { formatFullDate, senderName } from "../lib/format";
import { LABEL_CHIP, LABEL_DOT } from "../lib/labels";
import { cn } from "../lib/utils";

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

function ToolbarButton({
  label,
  icon,
  onClick,
  disabled,
  active,
}: {
  label: string;
  icon: Parameters<typeof Icon>[0]["icon"];
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex size-8 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:pointer-events-none disabled:opacity-40",
        active && "bg-nm-select text-nm-ink-strong",
      )}
    >
      <Icon icon={icon} className="size-[17px]" />
    </button>
  );
}

interface ReadingViewProps {
  message: MessageFull | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onDelete: () => void;
  /** Opens compose seeded as a reply to this message. */
  onReply: (message: MessageFull) => void;
  /** Star or unstar the open message. Absent when the runtime cannot star. */
  onToggleStar?: () => void;
  /** Archive the open message, or move it back to the inbox. */
  onArchive?: () => void;
  /** The labels a message can carry. Absent when the runtime cannot label. */
  labels?: Label[];
  onToggleLabel?: (labelId: number, on: boolean) => void;
  labelError?: string | null;
}

/**
 * A message as the content pane: the sender line, the serif subject, the labels
 * it carries, the body, and a reply bar. The HTML body is sanitized before it
 * reaches this view; plain text is the fallback. See context.md section 5 and
 * docs/DESIGN.md decisions 9, 12, and 13.
 */
export function ReadingView({
  message,
  loading,
  error,
  onBack,
  onDelete,
  onReply,
  onToggleStar,
  onArchive,
  labels,
  onToggleLabel,
  labelError,
}: ReadingViewProps) {
  const [labelMenu, setLabelMenu] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [imagesLoaded, setImagesLoaded] = useState(false);
  const hasImages = (message?.bodyHtml ?? "").includes("<img");

  // A new message starts with its images blocked again.
  useEffect(() => {
    setImagesLoaded(false);
  }, [message?.id]);

  // On request, swap each placeholder for its parked URL. Mutating the DOM
  // after render keeps React from re-inserting the blocked markup.
  useEffect(() => {
    if (!imagesLoaded || bodyRef.current === null) return;
    const images = bodyRef.current.querySelectorAll<HTMLImageElement>("img[data-ni-src]");
    images.forEach((image) => {
      const source = image.getAttribute("data-ni-src");
      // Many mail images are plain http, which the webview and https pages
      // block; their hosts serve https, so upgrade the scheme.
      if (source !== null) {
        image.setAttribute(
          "src",
          source.startsWith("http://") ? `https://${source.slice(7)}` : source,
        );
      }
      image.removeAttribute("data-ni-src");
    });
  }, [imagesLoaded, message?.bodyHtml]);

  const activeLabels = message
    ? labels?.filter((label) => (message.labelIds ?? []).includes(label.id)) ?? []
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-nm-panel">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-nm-line px-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13.5px] font-medium text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink"
        >
          <Icon icon={arrowLeft} className="size-4" />
          Back
        </button>
        <div className="flex items-center gap-0.5">
          {onToggleStar ? (
            <ToolbarButton
              label={message?.isStarred ? "Remove star" : "Star message"}
              icon={message?.isStarred ? starFill : star}
              onClick={onToggleStar}
              disabled={message === null}
              active={message?.isStarred}
            />
          ) : null}
          {onArchive ? (
            <ToolbarButton
              label={message?.mailbox === "archive" ? "Move to inbox" : "Archive message"}
              icon={message?.mailbox === "archive" ? archiveRestore : archive}
              onClick={onArchive}
              disabled={message === null}
            />
          ) : null}
          {labels && labels.length > 0 && onToggleLabel ? (
            <div className="relative">
              <ToolbarButton
                label="Labels"
                icon={tag}
                active={labelMenu}
                onClick={() => setLabelMenu((open) => !open)}
              />
              <Popover
                open={labelMenu}
                onClose={() => setLabelMenu(false)}
                className="min-w-[200px]"
              >
                {labels.map((label) => {
                  const on = (message?.labelIds ?? []).includes(label.id);
                  return (
                    <MenuItem
                      key={label.id}
                      onSelect={() => onToggleLabel(label.id, !on)}
                      icon={on ? check : tag}
                    >
                      <span className="flex flex-1 items-center gap-2">
                        <span
                          aria-hidden
                          className={cn("size-2 rounded-full", LABEL_DOT[label.color])}
                        />
                        <span className="flex-1 truncate">{label.name}</span>
                        {on ? <span className="text-[11px] text-nm-ink-3">On</span> : null}
                      </span>
                    </MenuItem>
                  );
                })}
                <MenuDivider />
                <p className="px-2 py-1 text-[11px] text-nm-ink-3">
                  Labels are applied manually.
                </p>
              </Popover>
            </div>
          ) : null}
          <ToolbarButton
            label="Delete message"
            icon={trash}
            onClick={onDelete}
            disabled={message === null}
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-full items-center justify-center p-8 text-[13.5px] text-nm-ink-2">
            Loading message...
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <p role="alert" className="text-[13.5px] text-destructive">
              {error}
            </p>
          </div>
        ) : message ? (
          <article className="w-full max-w-[900px] px-6 py-5">
            <div className="flex items-start gap-3">
              <MailAvatar
                seed={senderName(message.fromAddress)}
                label={senderName(message.fromAddress)}
                className="size-[38px] text-[13px]"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold text-nm-ink-strong">
                  {senderName(message.fromAddress)}
                </p>
                <p className="truncate text-[12px] text-nm-ink-2">{message.fromAddress}</p>
              </div>
              <time className="shrink-0 pt-0.5 text-[12px] text-nm-ink-3">
                {formatFullDate(message.receivedAt)}
              </time>
            </div>

            <h1 className="mt-5 font-serif text-[26px] leading-[1.25] font-medium text-nm-ink-strong">
              {message.subject || "(no subject)"}
            </h1>

            {activeLabels.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {activeLabels.map((label) => (
                  <span
                    key={label.id}
                    className={cn(
                      "rounded-[4px] px-1.5 py-[1px] text-[10.5px] leading-[15px] font-semibold",
                      LABEL_CHIP[label.color],
                    )}
                  >
                    {label.name}
                  </span>
                ))}
              </div>
            ) : null}

            {labelError ? (
              <p role="alert" className="mt-3 text-[12px] text-destructive">
                {labelError}
              </p>
            ) : null}

            <dl className="mt-3 space-y-0.5 text-[12px] text-nm-ink-2">
              <div className="flex gap-2">
                <dt className="w-8 shrink-0 font-medium">To</dt>
                <dd className="min-w-0 break-words">{message.toAddress}</dd>
              </div>
              {message.cc ? (
                <div className="flex gap-2">
                  <dt className="w-8 shrink-0 font-medium">Cc</dt>
                  <dd className="min-w-0 break-words">{message.cc}</dd>
                </div>
              ) : null}
            </dl>

            <div className="mt-6 border-t border-nm-line pt-6">
              {hasImages && !imagesLoaded ? (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-nm-line-2 bg-nm-field px-3 py-2">
                  <span className="text-[12.5px] text-nm-ink-2">
                    Images are hidden to protect your privacy.
                  </span>
                  <button
                    type="button"
                    onClick={() => setImagesLoaded(true)}
                    className="shrink-0 font-medium text-[12.5px] text-nm-accent hover:underline"
                  >
                    Load images
                  </button>
                </div>
              ) : null}
              {message.bodyHtml ? (
                <div
                  ref={bodyRef}
                  className="min-w-0 max-w-full space-y-3 break-words [overflow-wrap:anywhere] text-[15.5px] leading-[1.72] text-nm-ink [&_a]:text-nm-accent [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-nm-line [&_blockquote]:pl-3 [&_blockquote]:text-nm-ink-2 [&_code]:rounded [&_code]:bg-nm-field [&_code]:px-1 [&_h1]:text-[19px] [&_h1]:font-semibold [&_h2]:text-[17px] [&_h2]:font-semibold [&_hr]:border-nm-line [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-3 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-nm-field [&_pre]:p-3 [&_table]:mx-auto [&_table]:max-w-full [&_table]:border-collapse [&_td]:break-words [&_th]:break-words [&_img]:h-auto [&_img]:max-w-full [&_ul]:list-disc [&_ul]:pl-5"
                  // The body is sanitized before it reaches this view. See decision 13.
                  dangerouslySetInnerHTML={{ __html: message.bodyHtml }}
                />
              ) : message.bodyText ? (
                <pre className="max-w-full font-sans text-[15.5px] leading-[1.72] whitespace-pre-wrap break-words text-nm-ink">
                  {message.bodyText}
                </pre>
              ) : (
                <p className="text-[13.5px] text-nm-ink-2">This message has no content.</p>
              )}
            </div>

            {message.attachments.length > 0 ? (
              <section className="mt-6">
                <h2 className="text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase">
                  {message.attachments.length === 1
                    ? "1 attachment"
                    : `${message.attachments.length} attachments`}
                </h2>
                <ul className="mt-2 space-y-2">
                  {message.attachments.map((attachment) => (
                    <li key={attachment.id} className="flex items-start gap-2">
                      <Icon icon={file} className="mt-0.5 size-4 shrink-0 text-nm-ink-2" />
                      <div className="min-w-0">
                        <p className="truncate text-[13.5px] font-medium text-nm-ink">
                          {attachment.filename}
                        </p>
                        {attachmentDetails(attachment) ? (
                          <p className="truncate text-[12px] text-nm-ink-2">
                            {attachmentDetails(attachment)}
                          </p>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </article>
        ) : null}
      </div>

      {message ? (
        <div className="shrink-0 border-t border-nm-line px-6 py-3">
          <button
            type="button"
            onClick={() => onReply(message)}
            className="flex w-full max-w-[900px] items-center gap-2 rounded-lg border border-nm-line-2 bg-nm-field px-3.5 py-2.5 text-left text-[13.5px] text-nm-ink-3 transition-colors hover:border-nm-ink-3"
          >
            <Icon icon={paperPlane} className="size-4 shrink-0" />
            <span className="flex-1 truncate">Reply to {senderName(message.fromAddress)}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
