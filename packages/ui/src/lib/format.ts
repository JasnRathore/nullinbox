/**
 * Small presentation helpers shared by the Notion-variant screens. Dates are
 * rendered locally; the stored timestamps are ISO 8601 UTC.
 */

/** Split a display name into initials, for avatar fallbacks. */
export function initials(value: string): string {
  const words = value.trim().split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** A readable name from an email address' local part. */
export function senderName(address: string): string {
  const local = address.split("@")[0] ?? address;
  const words = local.split(/[._-]+/).filter(Boolean);
  if (words.length === 0) return address;
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** A stable non-negative hash for avatar seeds. */
function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(result);
}

/** Pastel avatar grounds, cooled to sit with the Notion palette. */
const AVATAR_COLORS = [
  "e9d5ff",
  "c7e0f4",
  "cdeccd",
  "f6e2b3",
  "f4d6e4",
  "dcdcd8",
  "f8d8c8",
  "cfe8e4",
];

/** A DiceBear `lorelei` avatar URL, seeded by the display name. */
export function avatarUrl(seed: string): string {
  const color = AVATAR_COLORS[hash(seed) % AVATAR_COLORS.length];
  const params = new URLSearchParams({
    seed,
    backgroundColor: color,
    backgroundType: "solid",
    radius: "50",
  });
  return `https://api.dicebear.com/9.x/lorelei/svg?${params.toString()}`;
}

/** The pastel ground behind an avatar, matching `avatarUrl`. */
export function avatarColor(seed: string): string {
  return `#${AVATAR_COLORS[hash(seed) % AVATAR_COLORS.length]}`;
}

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const SHORT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const FULL_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const NUMERIC_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

function atStartOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole days between two dates, ignoring the time of day. */
function dayDelta(iso: string, now: Date): number | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return Math.round((atStartOfDay(now) - atStartOfDay(date)) / 86_400_000);
}

/** The list's compact time: today shows a clock, otherwise a short date. */
export function formatListTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const delta = dayDelta(iso, now);
  if (delta === 0) return TIME_FORMAT.format(date);
  if (date.getFullYear() === now.getFullYear()) return SHORT_DATE_FORMAT.format(date);
  return NUMERIC_DATE_FORMAT.format(date);
}

/** A full date and time, for the reading view. */
export function formatFullDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${FULL_DATE_FORMAT.format(date)}, ${TIME_FORMAT.format(date)}`;
}

/** A day-group header: Today, Yesterday, or a weekday and date. */
export function dayHeader(iso: string, now = new Date()): string {
  const delta = dayDelta(iso, now);
  if (delta === 0) return "Today";
  if (delta === 1) return "Yesterday";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return FULL_DATE_FORMAT.format(date).replace(/, \d{4}$/, "");
}

/** The `YYYY-MM-DD` key that groups a message under its day header. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export interface DayGroup<T> {
  key: string;
  label: string;
  items: T[];
}

/** Group items newest-first into day sections, preserving their order. */
export function groupByDay<T extends { receivedAt: string }>(
  items: T[],
  now = new Date(),
): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const item of items) {
    const key = dayKey(item.receivedAt);
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.items.push(item);
    } else {
      groups.push({ key, label: dayHeader(item.receivedAt, now), items: [item] });
    }
  }
  return groups;
}

/** Escape a string for use inside a regular expression. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split text into matched and unmatched parts for a `<mark>` highlight. */
export function highlightParts(
  text: string,
  query: string,
): { text: string; match: boolean }[] {
  const needle = query.trim();
  if (needle.length === 0) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  const pattern = new RegExp(`(${escapeRegExp(needle)})`, "ig");
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) parts.push({ text: text.slice(lastIndex, index), match: false });
    parts.push({ text: match[0], match: true });
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) parts.push({ text: text.slice(lastIndex), match: false });
  return parts.length > 0 ? parts : [{ text, match: false }];
}
