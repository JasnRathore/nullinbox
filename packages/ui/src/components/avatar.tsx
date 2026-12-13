import { avatarColor, avatarUrl, initials } from "../lib/format";
import { cn } from "../lib/utils";

interface MailAvatarProps {
  /** The seed for the DiceBear avatar: an account name or sender address. */
  seed: string;
  /** The text used for the initials fallback. Defaults to the seed. */
  label?: string;
  className?: string;
}

/**
 * A mailbox avatar: a pastel ground with initials, and a DiceBear `lorelei`
 * image layered on top when it loads. Per context.md rule 12 the address is the
 * mailbox identity; the signed-in user never gets an avatar.
 */
export function MailAvatar({ seed, label, className }: MailAvatarProps) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full text-[9px] font-semibold text-[#3b3b3b]",
        className,
      )}
      style={{ backgroundColor: avatarColor(seed) }}
    >
      {initials(label ?? seed)}
      <img
        src={avatarUrl(seed)}
        alt=""
        loading="lazy"
        className="absolute inset-0 size-full object-cover"
      />
    </span>
  );
}
