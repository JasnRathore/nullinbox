import type { LabelColor } from "@nullinbox/client";

/** The label colours the server accepts, in palette order. */
export const LABEL_COLORS: readonly LabelColor[] = [
  "purple",
  "blue",
  "green",
  "yellow",
  "pink",
  "grey",
];

/** A tinted tag chip for a label, at the Notion tag scale. */
export const LABEL_CHIP: Record<LabelColor, string> = {
  purple: "bg-[var(--nm-tag-purple-bg)] text-[var(--nm-tag-purple-ink)]",
  blue: "bg-[var(--nm-tag-blue-bg)] text-[var(--nm-tag-blue-ink)]",
  green: "bg-[var(--nm-tag-green-bg)] text-[var(--nm-tag-green-ink)]",
  yellow: "bg-[var(--nm-tag-yellow-bg)] text-[var(--nm-tag-yellow-ink)]",
  pink: "bg-[var(--nm-tag-pink-bg)] text-[var(--nm-tag-pink-ink)]",
  grey: "bg-[var(--nm-tag-grey-bg)] text-[var(--nm-tag-grey-ink)]",
};

/** A small solid dot for a label. */
export const LABEL_DOT: Record<LabelColor, string> = {
  purple: "bg-[var(--nm-dot-purple)]",
  blue: "bg-[var(--nm-dot-blue)]",
  green: "bg-[var(--nm-dot-green)]",
  yellow: "bg-[var(--nm-dot-yellow)]",
  pink: "bg-[var(--nm-dot-pink)]",
  grey: "bg-[var(--nm-dot-grey)]",
};

/** A swatch used by the colour picker. */
export const LABEL_SWATCH: Record<LabelColor, string> = LABEL_DOT;
