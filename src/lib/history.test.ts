import { describe, expect, it } from "vitest";


import {
  filterHistory,
  filterHistorySessions,
  formatHistoryDate,
  groupHistorySessions,
} from "./history";
import type { HistoryEntry } from "./types";

const entries: HistoryEntry[] = [
  {
    id: "newer",
    parentId: "older",
    query: "How do I make pour-over coffee?",
    answer: "Use a medium grind and pour slowly.",
    model: "gpt-4.1-mini",
    createdAt: 1_700_000_000_000,
    updatedAt: null,
  },
  {
    id: "older",
    parentId: null,
    query: "Explain HTTPS",
    answer: "HTTPS encrypts traffic and proves identity.",
    model: null,
    createdAt: 1_600_000_000_000,
    updatedAt: 1_650_000_000_000,
  },
];

describe("filterHistory", () => {
  it("returns every entry when the search is empty or whitespace", () => {
    expect(filterHistory(entries, "")).toBe(entries);
    expect(filterHistory(entries, "   ")).toBe(entries);
  });

  it("matches queries case-insensitively", () => {
    expect(filterHistory(entries, "  COFFEE ").map((entry) => entry.id)).toEqual(["newer"]);
  });

  it("matches answer text as well as the question", () => {
    expect(filterHistory(entries, "encrypts").map((entry) => entry.id)).toEqual(["older"]);
  });

  it("returns no entries when nothing matches", () => {
    expect(filterHistory(entries, "kubernetes")).toEqual([]);
  });
});

describe("groupHistorySessions", () => {
  it("groups parent-linked turns into chronological sessions and titles them by the root prompt", () => {
    const turns: HistoryEntry[] = [
      {
        id: "follow-up",
        parentId: "root",
        query: "What grind should I use?",
        answer: "Medium grind.",
        model: "gpt-4.1-mini",
        createdAt: 300,
        updatedAt: null,
      },
      {
        id: "root",
        parentId: null,
        query: "How do I make pour-over coffee?",
        answer: "Use a medium grind.",
        model: "gpt-4.1-mini",
        createdAt: 100,
        updatedAt: null,
      },
      {
        id: "other",
        parentId: null,
        query: "Explain HTTPS",
        answer: "HTTPS encrypts traffic.",
        model: null,
        createdAt: 200,
        updatedAt: null,
      },
    ];
    const sessions = groupHistorySessions(turns);
    assertSessions(sessions);
  });

  it("filters sessions by any turn's question or answer", () => {
    const sessions = groupHistorySessions([
      {
        id: "root",
        parentId: null,
        query: "How do I make pour-over coffee?",
        answer: "Use a medium grind.",
        model: "gpt-4.1-mini",
        createdAt: 100,
        updatedAt: null,
      },
      {
        id: "follow-up",
        parentId: "root",
        query: "What grind should I use?",
        answer: "Medium grind.",
        model: "gpt-4.1-mini",
        createdAt: 300,
        updatedAt: null,
      },
    ]);
    expect(filterHistorySessions(sessions, "grind")).toHaveLength(1);
    expect(filterHistorySessions(sessions, "medium grind")[0].id).toBe("root");
    expect(filterHistorySessions(sessions, "kubernetes")).toEqual([]);
    expect(filterHistorySessions(sessions, " ")).toBe(sessions);
  });
});

function assertSessions(sessions: ReturnType<typeof groupHistorySessions>) {
  expect(sessions).toHaveLength(2);
  const coffee = sessions.find((session) => session.id === "root");
  expect(coffee).toBeTruthy();
  expect(coffee?.title).toBe("How do I make pour-over coffee?");
  expect(coffee?.entries.map((entry) => entry.id)).toEqual(["root", "follow-up"]);
  expect(coffee?.latestId).toBe("follow-up");
  expect(coffee?.updatedAt).toBe(300);
  expect(coffee?.model).toBe("gpt-4.1-mini");
  const https = sessions.find((session) => session.id === "other");
  expect(https?.entries).toHaveLength(1);
  expect(https?.model).toBeNull();
  // Most recently active session comes first.
  expect(sessions[0].id).toBe("root");
}

describe("formatHistoryDate", () => {
  it("formats valid timestamps and tolerates invalid values", () => {
    const now = new Date(2026, 11, 25, 12, 0, 0);
    const formatted = formatHistoryDate(new Date(2026, 11, 25, 9, 30, 0).getTime(), now);
    expect(formatted).toMatch(/Dec/);
    expect(formatted).toMatch(/25/);
    expect(formatHistoryDate(Number.NaN)).toBe("");
    expect(formatHistoryDate(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("includes the year for entries from earlier years", () => {
    const now = new Date(2026, 0, 1, 12, 0, 0);
    const formatted = formatHistoryDate(new Date(2025, 5, 15, 9, 0, 0).getTime(), now);
    expect(formatted).toMatch(/2025/);
  });
});
