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

/** A filled chip for a label. */
export const LABEL_CHIP: Record<LabelColor, string> = {
  purple:
    "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300",
  blue: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  green: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  yellow:
    "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
  pink: "bg-pink-100 text-pink-800 dark:bg-pink-950 dark:text-pink-300",
  grey: "bg-muted text-muted-foreground",
};

/** A small solid dot for a label. */
export const LABEL_DOT: Record<LabelColor, string> = {
  purple: "bg-purple-500",
  blue: "bg-blue-500",
  green: "bg-green-500",
  yellow: "bg-amber-500",
  pink: "bg-pink-500",
  grey: "bg-zinc-400",
};

/** A swatch used by the colour picker. */
export const LABEL_SWATCH: Record<LabelColor, string> = {
  purple: "bg-purple-500",
  blue: "bg-blue-500",
  green: "bg-green-500",
  yellow: "bg-amber-500",
  pink: "bg-pink-500",
  grey: "bg-zinc-400",
};
