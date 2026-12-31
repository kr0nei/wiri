import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowUp,
  CircleAlert,
  LoaderCircle,
  Pencil,
  RotateCw,
  Settings2,
  Square,
  X,
} from "lucide-react";

import { bridge } from "../lib/bridge";
import {
  errorOffersRetry,
  errorOffersSettings,
  errorTitle,
  normalizeAskError,
} from "../lib/errors";
import { formatHotkey, shortcutMatches } from "../lib/hotkey";
import {
  appShortcutsFromSettings,
  DEFAULT_APP_SHORTCUTS,
  EVENT_ASK_ACTIVITY,
  EVENT_ASK_CHUNK,
  EVENT_ASK_ENGINE,
  MAX_PROMPT_CHARS,
  type AppShortcuts,
  type AskActivity,
  type AskChunk,
  type AskEngine,
  type AskError,
  type AskResult,
  type HistoryEntry,
  type SettingsInfo,
} from "../lib/types";
import { ActivityWindow } from "./ActivityWindow";
import { MarkdownView } from "./MarkdownView";
import { ModelNote } from "./ModelNote";
import { ShortcutKeys } from "./ShortcutKeys";
import { Waveform, WiriMark } from "./WiriMark";

type ChatPhase = "idle" | "thinking" | "error";

interface ChatViewProps {
  entries: HistoryEntry[];
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function autosizeComposer(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  const maxHeight = 128;
  element.style.height = "auto";
  const next = Math.min(element.scrollHeight, maxHeight);
  element.style.height = `${Math.max(next, 34)}px`;
  element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
}

/**
 * Chat session opened from Settings → History. Shows all saved turns and lets the user continue
 * the conversation inline; each assistant answer keeps its model attribution at the bottom.
 */
export function ChatView({ entries }: ChatViewProps) {
  const [turns, setTurns] = useState<HistoryEntry[]>(entries);
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<ChatPhase>("idle");
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [streamingAnswer, setStreamingAnswer] = useState("");
  const [engine, setEngine] = useState<string | null>(null);
  const [activities, setActivities] = useState<AskActivity[]>([]);
  const [error, setError] = useState<AskError | null>(null);
  const [stopping, setStopping] = useState(false);
  const [shortcuts, setShortcuts] = useState<AppShortcuts>(DEFAULT_APP_SHORTCUTS);
  const [announcement, setAnnouncement] = useState("");

  const stageRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const requestIdRef = useRef<string | null>(null);
  const listenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const stopTimerRef = useRef<number | null>(null);

  const clearStopTimer = useCallback(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
  }, []);

  // Read shortcut settings for this session.
  useEffect(() => {
    let disposed = false;
    bridge
      .invoke<SettingsInfo>("get_settings")
      .then((info) => {
        if (!disposed) setShortcuts(appShortcutsFromSettings(info.settings));
      })
      .catch(() => {
        // Keep the defaults if settings can't be read.
      });
    return () => {
      disposed = true;
    };
  }, []);

  // Chat sessions stay open on focus loss like the answer card.
  useEffect(() => {
    void bridge.invoke("set_answer_open", { open: true }).catch(() => {});
  }, []);

  // Subscribe to streaming chunks, engine choice, and tool activity for this request.
  useEffect(() => {
    let disposed = false;
    let unlistenChunk: (() => void) | null = null;
    let unlistenEngine: (() => void) | null = null;
    let unlistenActivity: (() => void) | null = null;
    listenerReadyRef.current = bridge
      .listen<AskChunk>(EVENT_ASK_CHUNK, (chunk) => {
        if (!chunk.delta || chunk.requestId !== requestIdRef.current) return;
        setStreamingAnswer((previous) => previous + chunk.delta);
      })
      .then((off) => {
        if (disposed) off();
        else unlistenChunk = off;
      })
      .catch((err) => console.warn("Wiri couldn't subscribe to chat updates", err));
    void bridge
      .listen<AskEngine>(EVENT_ASK_ENGINE, (update) => {
        if (disposed || update.requestId !== requestIdRef.current) return;
        if (update.engine.trim()) setEngine(update.engine);
      })
      .then((off) => {
        if (disposed) off();
        else unlistenEngine = off;
      })
      .catch((err) => console.warn("Wiri couldn't subscribe to the answer engine", err));
    void bridge
      .listen<AskActivity>(EVENT_ASK_ACTIVITY, (activity) => {
        if (disposed || activity.requestId !== requestIdRef.current) return;
        setActivities((previous) => {
          const index = previous.findIndex((entry) => entry.id === activity.id);
          if (index < 0) return [...previous, activity];
          const next = [...previous];
          next[index] = activity;
          return next;
        });
      })
      .then((off) => {
        if (disposed) off();
        else unlistenActivity = off;
      })
      .catch((err) => console.warn("Wiri couldn't subscribe to chat activity", err));
    return () => {
      disposed = true;
      if (unlistenChunk) unlistenChunk();
      if (unlistenEngine) unlistenEngine();
      if (unlistenActivity) unlistenActivity();
    };
  }, []);

  // Keep the native window sized to the measured chat card.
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

  // Focus the composer and show the newest turn when the chat opens.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const element = inputRef.current;
      if (element) {
        element.focus({ preventScroll: true });
        autosizeComposer(element);
      }
      const thread = threadRef.current;
      if (thread) thread.scrollTop = thread.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Keep the newest message and streaming answer in view.
  useEffect(() => {
    const thread = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [turns, pendingQuestion, streamingAnswer, activities]);

  // Cancel an in-flight follow-up when the chat closes or switches views.
  useEffect(() => {
    return () => {
      const id = requestIdRef.current;
      requestIdRef.current = null;
      if (id) {
        void bridge.invoke("cancel_request", { requestId: id }).catch(() => {});
      }
      if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
    };
  }, []);

  const hideWindow = useCallback(() => {
    const id = requestIdRef.current;
    requestIdRef.current = null;
    if (id) {
      void bridge.invoke("cancel_request", { requestId: id }).catch(() => {});
    }
    void bridge.invoke("hide_window").catch(() => {});
  }, []);

  const openSettings = useCallback(() => {
    void bridge.invoke("open_settings").catch(() => {});
  }, []);

  const startDrag = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, textarea, .hud-key, .paper-kbd")) return;
    void bridge.invoke("start_dragging").catch(() => {});
  };

  const submit = useCallback(
    async (override?: string) => {
      if (requestIdRef.current || phase === "thinking") return;
      const question = (override ?? query).trim();
      if (!question) return;

      if (question.length > MAX_PROMPT_CHARS) {
        setPendingQuestion(question);
        setError({
          code: "invalid_request",
          message: `That question is too long (maximum ${MAX_PROMPT_CHARS.toLocaleString()} characters). Try shortening it.`,
          retryable: false,
        });
        setPhase("error");
        return;
      }

      const requestId = newRequestId();
      requestIdRef.current = requestId;
      const parentId = turns.length > 0 ? turns[turns.length - 1].id : null;
      clearStopTimer();
      setStopping(false);
      setError(null);
      setPhase("thinking");
      setPendingQuestion(question);
      setStreamingAnswer("");
      setEngine(null);
      setActivities([]);
      setQuery("");
      setAnnouncement("");

      await listenerReadyRef.current;
      if (requestIdRef.current !== requestId) return;

      try {
        const result = await bridge.invoke<AskResult>("ask", {
          requestId,
          prompt: question,
          parentId,
        });
        if (requestIdRef.current !== requestId) return;
        requestIdRef.current = null;
        clearStopTimer();
        setStopping(false);

        if (result.cancelled) {
          setPhase("idle");
          setPendingQuestion(null);
          setStreamingAnswer("");
          setEngine(null);
          setActivities([]);
          setQuery(question);
          setAnnouncement("Stopped. Your follow-up is ready to edit.");
          return;
        }

        const newEntry: HistoryEntry = {
          id: result.requestId,
          parentId,
          query: question,
          answer: result.text,
          model: result.model ?? null,
          createdAt: Date.now(),
          updatedAt: null,
        };
        setTurns((previous) => [...previous, newEntry]);
        setPhase("idle");
        setPendingQuestion(null);
        setStreamingAnswer("");
        setEngine(null);
        setActivities([]);
        setAnnouncement("Answer ready");
      } catch (err) {
        if (requestIdRef.current !== requestId) return;
        requestIdRef.current = null;
        clearStopTimer();
        setStopping(false);
        setStreamingAnswer("");
        setError(normalizeAskError(err));
        setPhase("error");
      }
    },
    [query, phase, turns, clearStopTimer],
  );

  const stop = useCallback(() => {
    const id = requestIdRef.current;
    if (!id || stopping) return;
    setStopping(true);
    void bridge.invoke<boolean>("cancel_request", { requestId: id }).catch(() => {});
    clearStopTimer();
    stopTimerRef.current = window.setTimeout(() => {
      if (requestIdRef.current !== id) return;
      requestIdRef.current = null;
      setStopping(false);
      setPhase("idle");
      setPendingQuestion(null);
      setStreamingAnswer("");
      setEngine(null);
      setActivities([]);
      setQuery(pendingQuestion ?? "");
      setAnnouncement("Stopped. Your follow-up is ready to edit.");
    }, 1500);
  }, [stopping, pendingQuestion, clearStopTimer]);

  const editPending = useCallback(() => {
    if (!pendingQuestion) return;
    setQuery(pendingQuestion);
    setPendingQuestion(null);
    setStreamingAnswer("");
    setError(null);
    setPhase("idle");
    window.requestAnimationFrame(() => {
      const element = inputRef.current;
      if (!element) return;
      element.focus({ preventScroll: true });
      const end = element.value.length;
      try {
        element.setSelectionRange(end, end);
      } catch {
        // Focus is enough if selection isn't available yet.
      }
      autosizeComposer(element);
    });
  }, [pendingQuestion]);

  const insertNewline = useCallback(() => {
    const element = inputRef.current;
    if (!element) return;
    const start = element.selectionStart ?? query.length;
    const end = element.selectionEnd ?? query.length;
    const next = `${query.slice(0, start)}\n${query.slice(end)}`;
    setQuery(next);
    window.requestAnimationFrame(() => {
      const current = inputRef.current;
      if (!current) return;
      current.focus({ preventScroll: true });
      const caret = start + 1;
      try {
        current.setSelectionRange(caret, caret);
      } catch {
        // Focus is enough if selection isn't available yet.
      }
      autosizeComposer(current);
    });
  }, [query]);

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (shortcutMatches(event, shortcuts.newline)) {
      event.preventDefault();
      insertNewline();
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      void submit();
    }
  };

  // Window shortcuts: Esc closes; the configured Settings shortcut opens Settings.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        if (event.repeat) return;
        event.preventDefault();
        hideWindow();
        return;
      }

      if (shortcutMatches(event, shortcuts.settings)) {
        event.preventDefault();
        openSettings();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcuts, hideWindow, openSettings]);

  const thinking = phase === "thinking";
  const title = turns[0]?.query ?? "Conversation";
  const showError = phase === "error" && error !== null;
  const offersSettings = error ? errorOffersSettings(error) : false;
  const offersRetry = error ? errorOffersRetry(error) : false;

  return (
    <div className="palette-stage palette-stage--chat" ref={stageRef}>
      <div className="hud hud--answer" onMouseDown={startDrag}>
        <div className="hud__mark" aria-hidden="true">
          <WiriMark size={21} dotColor="var(--hud-dot)" />
        </div>
        <div className="hud__title-wrap">
          <span className="hud__eyebrow">Chat session</span>
          <span className="hud__title" title={title}>
            {title}
          </span>
        </div>
        <kbd className="hud-key hud-key--rose" title="Press Esc to dismiss">
          esc
        </kbd>
      </div>

      <section className="paper-card chat-card" aria-label={`Chat session: ${title}`}>
        <header className="paper-head" onMouseDown={startDrag}>
          <div className="paper-head__main">
            <span className="paper-eyebrow">
              <WiriMark size={13} className="paper-eyebrow__mark" dotColor="var(--pine-text)" />
              Wiri · Chat
            </span>
            <span className="paper-chip paper-chip--edited">
              {turns.length} {turns.length === 1 ? "turn" : "turns"}
            </span>
          </div>
          <div className="paper-head__actions">
            <button
              type="button"
              className="paper-icon-button"
              onClick={openSettings}
              title={`Settings (${formatHotkey(shortcuts.settings)})`}
              aria-label="Open settings"
            >
              <Settings2 size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="paper-icon-button"
              onClick={hideWindow}
              title="Close (Esc)"
              aria-label="Close chat"
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          className="chat-thread"
          ref={threadRef}
          role="log"
          aria-live="polite"
          aria-label="Conversation"
        >
          {turns.map((entry) => (
            <div key={entry.id} className="chat-turn">
              <div className="chat-message chat-message--user">
                <span className="chat-message__who">You</span>
                <p className="chat-message__question">{entry.query}</p>
              </div>
              <div className="chat-message chat-message--assistant">
                <div className="chat-message__head">
                  <WiriMark size={12} />
                  <span>Wiri</span>
                </div>
                <div className="chat-message__answer">
                  <MarkdownView markdown={entry.answer} />
                </div>
                <ModelNote model={entry.model} />
              </div>
            </div>
          ))}

          {pendingQuestion && (
            <div className="chat-turn chat-turn--pending">
              <div className="chat-message chat-message--user">
                <span className="chat-message__who">You</span>
                <p className="chat-message__question">{pendingQuestion}</p>
              </div>
              {thinking && (
                <div className="chat-message chat-message--assistant chat-message--thinking">
                  <div className="chat-message__head">
                    <WiriMark size={12} />
                    <span>{stopping ? "Stopping…" : "Wiri"}</span>
                  </div>
                  {streamingAnswer ? (
                    <div className="chat-message__answer">
                      <MarkdownView markdown={streamingAnswer} />
                    </div>
                  ) : (
                    <div className="chat-thinking-line" aria-label="Thinking">
                      <Waveform compact bars={4} tone="warm" active={!stopping} />
                      <span>{stopping ? "Stopping…" : "Thinking…"}</span>
                    </div>
                  )}
                  {engine === "opencode" && <ActivityWindow activities={activities} />}
                </div>
              )}
              {showError && error && (
                <div className="chat-message chat-message--assistant chat-message--error" role="alert">
                  <div className="chat-message__head">
                    <CircleAlert size={13} strokeWidth={2} aria-hidden="true" />
                    <span>{errorTitle(error.code)}</span>
                  </div>
                  <p className="chat-error-message">{error.message}</p>
                  <div className="chat-error-actions">
                    <button type="button" className="paper-action" onClick={editPending}>
                      <Pencil size={13} strokeWidth={1.9} aria-hidden="true" />
                      Edit question
                    </button>
                    <span className="flex-spacer" />
                    {offersSettings && (
                      <button
                        type="button"
                        className="paper-action paper-action--soft"
                        onClick={openSettings}
                      >
                        <Settings2 size={14} strokeWidth={1.9} aria-hidden="true" />
                        Open settings
                      </button>
                    )}
                    {offersRetry && (
                      <button
                        type="button"
                        className="paper-action paper-action--primary"
                        onClick={() => void submit(pendingQuestion ?? undefined)}
                      >
                        <RotateCw size={13} strokeWidth={2.1} aria-hidden="true" />
                        Try again
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="chat-composer">
          <div className="chat-composer__field">
            <textarea
              ref={inputRef}
              className="chat-composer__input"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                autosizeComposer(event.currentTarget);
              }}
              onKeyDown={handleComposerKeyDown}
              rows={1}
              placeholder="Ask a follow-up…"
              aria-label="Ask a follow-up"
              maxLength={MAX_PROMPT_CHARS}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="sentences"
              spellCheck={false}
            />
            <button
              type="button"
              className={`chat-composer__send${thinking ? " is-stop" : ""}`}
              onClick={thinking ? stop : () => void submit()}
              disabled={thinking ? stopping : !query.trim()}
              title={thinking ? "Stop generating" : "Send follow-up (Enter)"}
              aria-label={
                thinking
                  ? stopping
                    ? "Stopping"
                    : "Stop generating"
                  : "Send follow-up"
              }
            >
              {thinking ? (
                stopping ? (
                  <LoaderCircle size={17} className="spin" aria-hidden="true" />
                ) : (
                  <Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />
                )
              ) : (
                <ArrowUp size={18} strokeWidth={2.3} aria-hidden="true" />
              )}
            </button>
          </div>
          <p className="chat-composer__hint">
            <ShortcutKeys hotkey={shortcuts.newline} /> for a new line ·{" "}
            <kbd className="paper-kbd">Enter</kbd> to send
          </p>
        </footer>
      </section>

      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
