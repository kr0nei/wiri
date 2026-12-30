import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Check,
  CircleAlert,
  Copy,
  LoaderCircle,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";

import { bridge, copyTextToClipboard } from "../lib/bridge";
import { extractErrorMessage } from "../lib/errors";
import { formatHotkey, shortcutMatches } from "../lib/hotkey";
import { normalizeAnswer } from "../lib/markdown";
import {
  appShortcutsFromSettings,
  DEFAULT_APP_SHORTCUTS,
  type AppShortcuts,
  type HistoryEntry,
  type SettingsInfo,
} from "../lib/types";
import { MarkdownView } from "./MarkdownView";
import { ModelNote } from "./ModelNote";
import { ShortcutKeys } from "./ShortcutKeys";
import { WiriMark } from "./WiriMark";

interface AnswerViewProps {
  entry: HistoryEntry;
  onContinue: (entry: HistoryEntry) => void;
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function autosizeEditor(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  const maxHeight = 432;
  element.style.height = "auto";
  const next = Math.min(element.scrollHeight, maxHeight);
  element.style.height = `${Math.max(next, 176)}px`;
  element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
}

/**
 * The answer card reopened from an answer notification (or its toast click). It shows the saved
 * question + full Markdown answer and keeps the original Copy / Edit / Done / Cancel / Ask another
 * / ask-again behaviors. Esc or clicking away hides it, just like the earlier inline answer.
 */
export function AnswerView({ entry, onContinue }: AnswerViewProps) {
  const [answer, setAnswer] = useState(entry.answer);
  const [edited, setEdited] = useState(entry.updatedAt !== null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.answer);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [shortcuts, setShortcuts] = useState<AppShortcuts>(DEFAULT_APP_SHORTCUTS);

  const stageRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const selectAllOnEditRef = useRef(false);
  const wasEditingRef = useRef(false);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  // Shortcut changes apply as soon as this view opens or is reopened.
  useEffect(() => {
    let disposed = false;
    bridge
      .invoke<SettingsInfo>("get_settings")
      .then((info) => {
        if (!disposed) setShortcuts(appShortcutsFromSettings(info.settings));
      })
      .catch(() => {
        // Fall back to the default shortcuts if settings can't be read.
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  // Keep the native window sized to the measured answer card.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let frame = 0;
    let lastHeight = 0;
    const report = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const height = Math.ceil(stage.getBoundingClientRect().height);
        if (height > 0 && Math.abs(height - lastHeight) >= 0.5) {
          lastHeight = height;
          void bridge.invoke("set_palette_height", { height }).catch(() => {});
        }
      });
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(stage);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  // Focus the in-place editor when editing starts. The Edit button selects all; a click in the
  // answer places the caret at the end.
  useEffect(() => {
    if (!editing) return;
    const frame = window.requestAnimationFrame(() => {
      const element = editRef.current;
      if (!element) return;
      element.focus({ preventScroll: true });
      autosizeEditor(element);
      if (selectAllOnEditRef.current) {
        selectAllOnEditRef.current = false;
        element.select();
      } else {
        const end = element.value.length;
        element.setSelectionRange(end, end);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editing]);

  // Return focus to the Edit button after Done / Cancel so keyboard users keep their place.
  useEffect(() => {
    const wasEditing = wasEditingRef.current;
    if (wasEditing && !editing) {
      const frame = window.requestAnimationFrame(() => {
        editButtonRef.current?.focus({ preventScroll: true });
      });
      wasEditingRef.current = editing;
      return () => window.cancelAnimationFrame(frame);
    }
    wasEditingRef.current = editing;
  }, [editing]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, []);

  const hideWindow = useCallback(() => {
    void bridge.invoke("hide_window").catch(() => {});
  }, []);

  const openSettings = useCallback(() => {
    void bridge.invoke("open_settings").catch(() => {});
  }, []);

  const askAnother = useCallback(() => {
    void bridge.invoke("close_settings").catch((invokeError) => {
      setError(extractErrorMessage(invokeError, "Wiri couldn't open a fresh input box."));
    });
  }, []);

  const copyAnswer = useCallback(async () => {
    const text = editing ? draft : answer;
    if (!text.trim()) return;
    const ok = await copyTextToClipboard(text);
    clearCopyTimer();
    clearSavedTimer();
    setSavedFlash(false);
    if (ok) {
      setCopied(true);
      setCopyFailed(false);
      setAnnouncement(editing ? "Edited answer copied to clipboard" : "Answer copied to clipboard");
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        setAnnouncement("");
      }, 1800);
    } else {
      setCopied(false);
      setCopyFailed(true);
      setAnnouncement("Couldn't copy automatically. Select the text and press Ctrl+C.");
      copyTimerRef.current = window.setTimeout(() => {
        setCopyFailed(false);
        setAnnouncement("");
      }, 2600);
    }
  }, [editing, draft, answer, clearCopyTimer, clearSavedTimer]);

  const beginEditing = useCallback(
    (selectAll = false) => {
      if (editing) return;
      selectAllOnEditRef.current = selectAll;
      setDraft(answer);
      setEditing(true);
      setCopied(false);
      setCopyFailed(false);
      setSavedFlash(false);
      clearCopyTimer();
      clearSavedTimer();
      setAnnouncement(selectAll ? "Editing answer. Text selected." : "Editing answer.");
    },
    [editing, answer, clearCopyTimer, clearSavedTimer],
  );

  const finishEditing = useCallback(() => {
    if (!editing || !draft.trim()) return;
    const changed = normalizeAnswer(draft) !== normalizeAnswer(answer);
    setAnswer(draft);
    setEditing(false);
    setCopied(false);
    setCopyFailed(false);
    clearCopyTimer();
    if (changed) {
      clearSavedTimer();
      setEdited(true);
      setSavedFlash(true);
      setAnnouncement("Changes saved");
      savedTimerRef.current = window.setTimeout(() => setSavedFlash(false), 1800);
      // Keep the saved history entry in sync with the edited answer.
      void bridge
        .invoke("update_history_answer", { id: entry.id, answer: draft })
        .catch((invokeError) => {
          console.warn("Wiri couldn't update history", invokeError);
          setAnnouncement("Answer saved here, but history couldn't be updated.");
        });
    } else {
      setAnnouncement("No changes to save");
    }
  }, [editing, draft, answer, entry.id, clearCopyTimer, clearSavedTimer]);

  const cancelEditing = useCallback(() => {
    if (!editing) return;
    selectAllOnEditRef.current = false;
    setEditing(false);
    setDraft(answer);
    setCopied(false);
    setCopyFailed(false);
    setSavedFlash(false);
    clearCopyTimer();
    clearSavedTimer();
    setAnnouncement("Editing cancelled");
  }, [editing, answer, clearCopyTimer, clearSavedTimer]);

  const askAgain = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.invoke("ask_in_background", {
        requestId: newRequestId(),
        prompt: entry.query,
      });
      await bridge.invoke("hide_window");
    } catch (invokeError) {
      setBusy(false);
      setError(extractErrorMessage(invokeError, "Wiri couldn't start another request."));
    }
  }, [busy, entry.query]);

  // Window shortcuts: Esc cancels editing first, then hides; Settings/Copy/Edit come from Settings.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        if (event.repeat) return;
        event.preventDefault();
        if (editing) cancelEditing();
        else hideWindow();
        return;
      }

      if (shortcutMatches(event, shortcuts.settings)) {
        event.preventDefault();
        openSettings();
        return;
      }

      if (editing) return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (shortcutMatches(event, shortcuts.copy)) {
        const selection = window.getSelection()?.toString() ?? "";
        if (selection.trim().length > 0) return;
        event.preventDefault();
        void copyAnswer();
        return;
      }

      if (shortcutMatches(event, shortcuts.edit)) {
        event.preventDefault();
        beginEditing(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editing,
    shortcuts,
    cancelEditing,
    hideWindow,
    openSettings,
    copyAnswer,
    beginEditing,
  ]);

  const startDrag = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, textarea, .hud-key, .paper-kbd")) return;
    void bridge.invoke("start_dragging").catch(() => {});
  };

  const handleAnswerClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (editing) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    // Links, buttons (including code-block copy) and other interactive children own the click.
    if (target.closest("a, button, input, summary, [data-no-edit]")) return;
    // Don't hijack a click that finishes a text selection — let people select and copy freely.
    const selection = window.getSelection()?.toString() ?? "";
    if (selection.trim().length > 0) return;
    beginEditing(false);
  };

  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelEditing();
      return;
    }
    if (shortcutMatches(event, shortcuts.copy)) {
      const element = event.currentTarget;
      if (element.selectionStart === element.selectionEnd) {
        event.preventDefault();
        event.stopPropagation();
        void copyAnswer();
      }
      return;
    }
    if (shortcutMatches(event, shortcuts.save)) {
      event.preventDefault();
      event.stopPropagation();
      finishEditing();
    }
  };

  const copyText = editing ? draft : answer;
  const copyLabel = copied ? "Copied" : copyFailed ? "Copy failed" : "Copy";

  return (
    <div
      className={`palette-stage palette-stage--answer${editing ? " is-editing" : ""}`}
      ref={stageRef}
    >
      <div className="hud hud--answer" onMouseDown={startDrag}>
        <div className="hud__mark" aria-hidden="true">
          <WiriMark size={21} dotColor="var(--hud-dot)" />
        </div>
        <div className="hud__title-wrap">
          <span className="hud__eyebrow">You asked</span>
          <span className="hud__title" title={entry.query}>
            {entry.query}
          </span>
        </div>
        <kbd className="hud-key hud-key--rose" title="Press Esc to dismiss">
          esc
        </kbd>
      </div>

      <section
        className={`paper-card${editing ? " is-editing" : ""}`}
        aria-label="Wiri's answer"
      >
        <header className="paper-head" onMouseDown={startDrag}>
          <div className="paper-head__main">
            <span className="paper-eyebrow">
              <WiriMark size={13} className="paper-eyebrow__mark" dotColor="var(--pine-text)" />
              {editing ? "Wiri · Editing" : "Wiri · Answer"}
            </span>
            {!editing && edited && <span className="paper-chip paper-chip--edited">Edited</span>}
            {!editing && savedFlash && (
              <span className="paper-chip paper-chip--saved" role="status">
                <Check size={11} strokeWidth={2.7} aria-hidden="true" />
                Saved
              </span>
            )}
          </div>
          <div className="paper-head__actions">
            <button
              type="button"
              className={`paper-copy${copied ? " is-success" : ""}${copyFailed ? " is-error" : ""}`}
              onClick={() => void copyAnswer()}
              disabled={!copyText.trim()}
              title={`Copy answer (${formatHotkey(shortcuts.copy)})`}
              aria-label={copied ? "Answer copied" : copyFailed ? "Copy failed" : "Copy answer"}
            >
              <span className="paper-copy__icon" aria-hidden="true">
                {copied ? (
                  <Check size={14} strokeWidth={2.6} />
                ) : (
                  <Copy size={14} strokeWidth={1.9} />
                )}
              </span>
              <span>{copyLabel}</span>
            </button>
            {editing ? (
              <>
                <button
                  type="button"
                  className="paper-action paper-action--primary"
                  onClick={finishEditing}
                  disabled={!draft.trim()}
                  title={`Save changes (${formatHotkey(shortcuts.save)})`}
                >
                  <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                  Done
                </button>
                <button
                  type="button"
                  className="paper-action"
                  onClick={cancelEditing}
                  title="Discard edits (Esc)"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className="paper-icon-button"
                onClick={() => void askAgain()}
                disabled={busy}
                title="Ask this question again"
                aria-label="Ask this question again"
              >
                {busy ? (
                  <LoaderCircle size={15} className="spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
                )}
              </button>
            )}
            <button
              type="button"
              className="paper-icon-button"
              onClick={hideWindow}
              title="Close (Esc)"
              aria-label="Close answer"
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="paper-body-wrap">
          <div className={`paper-body${editing ? " is-editing" : ""}`} ref={bodyRef}>
            {editing ? (
              <textarea
                ref={editRef}
                className="answer-editor"
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  autosizeEditor(event.currentTarget);
                }}
                onKeyDown={handleEditorKeyDown}
                aria-label="Edit answer"
                spellCheck
                autoComplete="off"
              />
            ) : (
              <div
                className="answer-content"
                onClick={handleAnswerClick}
                title="Click to edit"
              >
                <MarkdownView markdown={answer} />
              </div>
            )}
          </div>
          <div className="paper-fade" aria-hidden="true" />
        </div>

        <footer className="paper-foot">
          {editing ? (
            <div className="paper-hint">
              <span className="paper-aa" aria-hidden="true">
                Aa
              </span>
              <span>
                <ShortcutKeys hotkey={shortcuts.save} /> to save
              </span>
              <span className="dot">·</span>
              <span>
                <kbd className="paper-kbd">Esc</kbd> to cancel
              </span>
              <span className="dot">·</span>
              <span>
                <ShortcutKeys hotkey={shortcuts.copy} /> copies all
              </span>
            </div>
          ) : (
            <>
              <div className="paper-hint">
                <span className="paper-aa" aria-hidden="true">
                  Aa
                </span>
                <span>Click the answer to edit</span>
                <span className="dot">·</span>
                <span>
                  <ShortcutKeys hotkey={shortcuts.edit} />
                </span>
              </div>
              <div className="paper-foot__actions">
                <button
                  ref={editButtonRef}
                  type="button"
                  className="paper-action"
                  onClick={() => beginEditing(true)}
                >
                  <Pencil size={13} strokeWidth={1.9} aria-hidden="true" />
                  Edit
                </button>
                <button
                  type="button"
                  className="paper-action paper-action--iris"
                  onClick={() => onContinue(entry)}
                  title="Ask a follow-up using this answer as context"
                >
                  <MessageSquarePlus size={14} strokeWidth={2} aria-hidden="true" />
                  Continue conversation
                </button>
                <button
                  type="button"
                  className="paper-action paper-action--soft"
                  onClick={askAnother}
                >
                  <Plus size={14} strokeWidth={2.1} aria-hidden="true" />
                  Ask another
                </button>
              </div>
            </>
          )}
        </footer>
        <ModelNote model={entry.model} />
      </section>

      {error && (
        <div className="hud-error" role="alert">
          <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
