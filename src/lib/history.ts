import type { HistoryEntry } from "./types";

/** Case-insensitive search across both sides of each saved query/answer pair. */
export function filterHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter(
    (entry) =>
      entry.query.toLowerCase().includes(needle) || entry.answer.toLowerCase().includes(needle),
  );
}

/** Human-readable local timestamp; returns an empty string for unusable values. */
export function formatHistoryDate(timestamp: number, now = new Date()): string {
  if (!Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}
