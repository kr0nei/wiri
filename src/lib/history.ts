import type { HistoryEntry } from "./types";

export interface HistorySession {
  /** Id of the first turn in the conversation. */
  id: string;
  /** Initial prompt, used as the session title. */
  title: string;
  /** Turns in chronological order (oldest first). */
  entries: HistoryEntry[];
  /** Id of the newest turn, used as the parent when continuing the session. */
  latestId: string;
  /** Newest activity timestamp across all turns. */
  updatedAt: number;
  /** Model from the newest turn that recorded one. */
  model: string | null;
}

/** Case-insensitive search across both sides of each saved query/answer pair. */
export function filterHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter(
    (entry) =>
      entry.query.toLowerCase().includes(needle) || entry.answer.toLowerCase().includes(needle),
  );
}

function parentDepth(entry: HistoryEntry, byId: Map<string, HistoryEntry>): number {
  let depth = 0;
  let cursor = entry;
  const seen = new Set<string>([entry.id]);
  while (cursor.parentId && byId.has(cursor.parentId) && !seen.has(cursor.parentId)) {
    seen.add(cursor.parentId);
    cursor = byId.get(cursor.parentId)!;
    depth += 1;
  }
  return depth;
}

function rootId(entry: HistoryEntry, byId: Map<string, HistoryEntry>): string {
  let cursor = entry;
  const seen = new Set<string>([entry.id]);
  while (cursor.parentId && byId.has(cursor.parentId) && !seen.has(cursor.parentId)) {
    seen.add(cursor.parentId);
    cursor = byId.get(cursor.parentId)!;
  }
  return cursor.id;
}

/**
 * Groups flat history entries into conversation sessions using their parent links. Turns without
 * a known parent start a new session; sessions are ordered by most recent activity.
 */
export function groupHistorySessions(entries: HistoryEntry[]): HistorySession[] {
  if (entries.length === 0) return [];
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const groups = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    const root = rootId(entry, byId);
    const group = groups.get(root);
    if (group) group.push(entry);
    else groups.set(root, [entry]);
  }

  const sessions: HistorySession[] = [];
  for (const [root, group] of groups) {
    const ordered = [...group].sort((a, b) => {
      const depthDiff = parentDepth(a, byId) - parentDepth(b, byId);
      if (depthDiff !== 0) return depthDiff;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return a.id.localeCompare(b.id);
    });
    const first = ordered[0];
    const latest = ordered[ordered.length - 1];
    const updatedAt = ordered.reduce(
      (latestAt, entry) => Math.max(latestAt, entry.updatedAt ?? entry.createdAt, entry.createdAt),
      0,
    );
    let model: string | null = null;
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      if (ordered[index].model) {
        model = ordered[index].model;
        break;
      }
    }
    sessions.push({
      id: root,
      title: first.query,
      entries: ordered,
      latestId: latest.id,
      updatedAt,
      model,
    });
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
  return sessions;
}

/** Case-insensitive search over session titles and all turns in each session. */
export function filterHistorySessions(
  sessions: HistorySession[],
  query: string,
): HistorySession[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return sessions;
  return sessions.filter((session) =>
    session.entries.some(
      (entry) =>
        entry.query.toLowerCase().includes(needle) ||
        entry.answer.toLowerCase().includes(needle),
    ),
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
