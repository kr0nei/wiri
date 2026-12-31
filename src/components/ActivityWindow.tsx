import { useEffect, useRef } from "react";
import {
  Bot,
  Check,
  CircleAlert,
  Code2,
  FileText,
  FolderSearch,
  Globe,
  LoaderCircle,
  Pencil,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";

import type { AskActivity } from "../lib/types";
import { WiriMark } from "./WiriMark";

function activityIcon(tool: string) {
  switch (tool) {
    case "websearch":
    case "web_search":
      return Search;
    case "execute":
    case "code":
      return Code2;
    case "shell":
    case "bash":
      return Terminal;
    case "read":
      return FileText;
    case "webfetch":
    case "web_fetch":
      return Globe;
    case "grep":
    case "glob":
    case "list":
      return FolderSearch;
    case "task":
    case "subagent":
      return Bot;
    case "edit":
    case "write":
    case "patch":
      return Pencil;
    default:
      return Wrench;
  }
}

function formatActivityDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

interface ActivityWindowProps {
  activities: AskActivity[];
}

/** Small activity window that lists OpenCode tool calls while an answer is generated. */
export function ActivityWindow({ activities }: ActivityWindowProps) {
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [activities]);

  return (
    <section className="activity-card" aria-label="OpenCode activity" aria-live="polite">
      <header className="activity-head">
        <span className="activity-eyebrow">
          <WiriMark size={12} className="activity-eyebrow__mark" dotColor="var(--pine-text)" />
          Wiri · Activity
        </span>
        <span className="activity-engine">OpenCode</span>
      </header>
      <ul className="activity-list" ref={listRef}>
        {activities.map((activity) => {
          const Icon = activityIcon(activity.tool);
          const duration = formatActivityDuration(activity.durationMs);
          return (
            <li key={activity.id} className={`activity-row activity-row--${activity.status}`}>
              <span className="activity-row__icon" aria-hidden="true">
                <Icon size={14} strokeWidth={1.9} />
              </span>
              <div className="activity-row__text">
                <span className="activity-row__label">{activity.label}</span>
                {activity.detail && (
                  <span className="activity-row__detail" title={activity.detail}>
                    {activity.detail}
                  </span>
                )}
                {activity.status === "error" && activity.error && (
                  <span className="activity-row__error">{activity.error}</span>
                )}
              </div>
              <span className="activity-row__meta">
                {duration && <span className="activity-row__duration">{duration}</span>}
                {activity.status === "error" ? (
                  <CircleAlert size={13} strokeWidth={2.1} aria-label="Failed" />
                ) : activity.status === "running" ? (
                  <LoaderCircle size={13} className="spin" aria-label="Running" />
                ) : (
                  <Check size={13} strokeWidth={2.4} aria-label="Done" />
                )}
              </span>
            </li>
          );
        })}
        {!activities.some((activity) => activity.status === "running") && (
          <li className="activity-row activity-row--active">
            <span className="activity-row__icon" aria-hidden="true">
              <LoaderCircle size={14} className="spin" />
            </span>
            <div className="activity-row__text">
              <span className="activity-row__label">
                {activities.length === 0 ? "Thinking…" : "Working…"}
              </span>
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}
