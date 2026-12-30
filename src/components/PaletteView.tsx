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
  Bot,
  Check,
  CircleAlert,
  Code2,
  Copy,
  FileText,
  FolderSearch,
  Globe,
  LoaderCircle,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react";

import { bridge, copyTextToClipboard } from "../lib/bridge";
import {
  errorOffersRetry,
  errorOffersSettings,
  errorTitle,
  extractErrorMessage,
  normalizeAskError,
} from "../lib/errors";
import { formatHotkey, shortcutMatches } from "../lib/hotkey";
import { normalizeAnswer } from "../lib/markdown";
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
  type ConversationSeed,
  type SettingsInfo,
} from "../lib/types";
import { MarkdownView } from "./MarkdownView";
import { ModelNote } from "./ModelNote";
import { ShortcutKeys } from "./ShortcutKeys";
import { Waveform, WiriMark } from "./WiriMark";

type Phase = "idle" | "thinking" | "answer" | "error";

function newRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function autosizeInput(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  const maxHeight = 128;
  element.style.height = "auto";
  const next = Math.min(element.scrollHeight, maxHeight);
  element.style.height = `${Math.max(next, 26)}px`;
  element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
}

function autosizeEditor(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  const maxHeight = 432;
  element.style.height = "auto";
  const next = Math.min(element.scrollHeight, maxHeight);
  element.style.height = `${Math.max(next, 176)}px`;
  element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
}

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

interface PaletteViewProps {
  /** Set when "Continue conversation" is clicked on a reopened answer card. */
  initialConversation?: ConversationSeed | null;
  onInitialConversationConsumed?: () => void;
}

export function PaletteView({
  initialConversation = null,
  onInitialConversationConsumed,
}: PaletteViewProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  // Non-null while the next question continues from a previous answer (parent history id).
  const [conversation, setConversation] = useState<ConversationSeed | null>(
    initialConversation,
  );
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [answer, setAnswer] = useState("");
  const [answerModel, setAnswerModel] = useState<string | null>(null);
  const [originalAnswer, setOriginalAnswer] = useState("");
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<AskError | null>(null);
  const [stopping, setStopping] = useState(false);
  // Set to "opencode" once the agent engine starts, which enables the activity window.
  const [engine, setEngine] = useState<string | null>(null);
  const [activities, setActivities] = useState<AskActivity[]>([]);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // null while Settings are being fetched; false = classic inline flow; true = background + toast.
  const [backgroundMode, setBackgroundMode] = useState<boolean | null>(null);
  const [backgroundStarting, setBackgroundStarting] = useState(false);
  const [backgroundError, setBackgroundError] = useState<string | null>(null);
  const [shortcuts, setShortcuts] = useState<AppShortcuts>(DEFAULT_APP_SHORTCUTS);

  const stageRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const activityListRef = useRef<HTMLUListElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);

  const requestIdRef = useRef<string | null>(null);
  const listenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const copyTimerRef = useRef<number | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const wasEditingRef = useRef(false);
  const selectAllOnEditRef = useRef(false);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const clearStopTimer = useCallback(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
  }, []);

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  // A conversation seed from a reopened answer card is copied into local state above; clear the
  // seed in App right away so the next summon starts a fresh conversation.
  useEffect(() => {
    if (initialConversation) onInitialConversationConsumed?.();
    // Intentionally mount-only: later prop changes should not reset local conversation state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Read the saved answer mode on every summon (Settings may have changed it since last time).
  useEffect(() => {
    let disposed = false;
    bridge
      .invoke<SettingsInfo>("get_settings")
      .then((info) => {
        if (disposed) return;
        setBackgroundMode(info.settings.backgroundAnswers);
        setShortcuts(appShortcutsFromSettings(info.settings));
      })
      .catch(() => {
        // If settings can't be read, stay with the safe classic inline behavior.
        if (!disposed) setBackgroundMode(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  // While an answer is generating or displayed, Rust ignores focus loss so clicking away does not
  // close the window; the explicit X (or Esc/hotkey) dismisses it. Settings mode is never
  // overwritten.
  useEffect(() => {
    void bridge
      .invoke("set_answer_open", { open: phase === "thinking" || phase === "answer" })
      .catch(() => {});
  }, [phase]);

  // Subscribe to streamed chunks, engine selection, and tool activity for this palette session.
  useEffect(() => {
    let disposed = false;
    let unlistenChunk: (() => void) | null = null;
    let unlistenEngine: (() => void) | null = null;
    let unlistenActivity: (() => void) | null = null;
    listenerReadyRef.current = bridge
      .listen<AskChunk>(EVENT_ASK_CHUNK, (chunk) => {
        if (!chunk.delta || chunk.requestId !== requestIdRef.current) return;
        setAnswer((previous) => previous + chunk.delta);
      })
      .then((off) => {
        if (disposed) off();
        else unlistenChunk = off;
      })
      .catch((err) => console.warn("Wiri couldn't subscribe to answer updates", err));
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
      .catch((err) => console.warn("Wiri couldn't subscribe to tool activity", err));
    return () => {
      disposed = true;
      if (unlistenChunk) unlistenChunk();
      if (unlistenEngine) unlistenEngine();
      if (unlistenActivity) unlistenActivity();
    };
  }, []);

  // Keep the newest activity visible inside the small log window.
  useEffect(() => {
    const list = activityListRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [activities]);

  // Cancel in-flight work and clear timers when this palette session unmounts.
  useEffect(() => {
    return () => {
      const id = requestIdRef.current;
      requestIdRef.current = null;
      if (id) {
        void bridge.invoke("cancel_request", { requestId: id }).catch(() => {});
      }
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  // Keep the native window sized to the measured HUD + paper card (including shadow margins).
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

  // Focus and size the ask field whenever the palette returns to idle (including first mount).
  useEffect(() => {
    if (phase !== "idle") return;
    const frame = window.requestAnimationFrame(() => {
      const element = inputRef.current;
      if (!element) return;
      autosizeInput(element);
      element.focus({ preventScroll: true });
      const end = element.value.length;
      try {
        element.setSelectionRange(end, end);
      } catch {
        // Some WebView versions disallow setSelectionRange before first layout; focus is enough.
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [phase]);

  // When editing starts, focus the in-place editor. The Edit button selects all; a click in the
  // answer places the caret at the end of the text.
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
    if (wasEditing && !editing && phase === "answer") {
      const frame = window.requestAnimationFrame(() => {
        editButtonRef.current?.focus({ preventScroll: true });
      });
      wasEditingRef.current = editing;
      return () => window.cancelAnimationFrame(frame);
    }
    wasEditingRef.current = editing;
  }, [editing, phase]);

  // While streaming, keep the newest text in view. When the answer completes, start at the top.
  useEffect(() => {
    if (phase === "thinking" && answer && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [phase, answer]);

  useEffect(() => {
    if (phase === "answer" && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [phase]);

  const openSettings = useCallback(() => {
    void bridge.invoke("open_settings").catch(() => {});
  }, []);

  const hidePalette = useCallback(() => {
    const id = requestIdRef.current;
    requestIdRef.current = null;
    if (id) {
      void bridge.invoke("cancel_request", { requestId: id }).catch(() => {});
    }
    void bridge.invoke("hide_window").catch(() => {});
  }, []);

  const submit = useCallback(
    async (override?: string) => {
      if (requestIdRef.current || backgroundStarting || backgroundMode === null) return;
      const question = (override ?? query).trim();
      if (!question) return;

      if (question.length > MAX_PROMPT_CHARS) {
        setSubmittedQuery(question);
        setError({
          code: "invalid_request",
          message: `That question is too long (maximum ${MAX_PROMPT_CHARS.toLocaleString()} characters). Try shortening it.`,
          retryable: false,
        });
        setPhase("error");
        return;
      }

      if (backgroundMode) {
        // Opt-in background flow: hand off to Rust, close immediately, get a notification later.
        setBackgroundStarting(true);
        setBackgroundError(null);
        try {
          await bridge.invoke("ask_in_background", {
            requestId: newRequestId(),
            prompt: question,
            parentId: conversation?.parentId ?? null,
          });
          setQuery("");
          try {
            await bridge.invoke("hide_window");
          } catch (hideError) {
            setBackgroundStarting(false);
            setBackgroundError(
              extractErrorMessage(
                hideError,
                "The answer is on its way, but Wiri couldn't close the input box.",
              ),
            );
          }
        } catch (invokeError) {
          setBackgroundStarting(false);
          setBackgroundError(
            extractErrorMessage(invokeError, "Wiri couldn't start that request. Try again."),
          );
        }
        return;
      }

      // Default classic flow: stay open, stream, and show the answer inline.
      const requestId = newRequestId();
      requestIdRef.current = requestId;
      clearStopTimer();
      clearCopyTimer();
      clearSavedTimer();
      setStopping(false);
      setEngine(null);
      setActivities([]);
      setError(null);
      setEditing(false);
      setDraft("");
      setCopied(false);
      setCopyFailed(false);
      setSavedFlash(false);
      setAnnouncement("");
      setAnswer("");
      setAnswerModel(null);
      setOriginalAnswer("");
      setHistoryId(null);
      setSubmittedQuery(question);
      selectAllOnEditRef.current = false;
      setPhase("thinking");

      // Make sure the chunk listener is attached before the request can produce output.
      await listenerReadyRef.current;
      if (requestIdRef.current !== requestId) return;

      try {
        const result = await bridge.invoke<AskResult>("ask", {
          requestId,
          prompt: question,
          parentId: conversation?.parentId ?? null,
        });
        if (requestIdRef.current !== requestId) return;
        requestIdRef.current = null;
        clearStopTimer();
        setStopping(false);

        if (result.cancelled) {
          setHistoryId(null);
          setPhase("idle");
          setAnswer("");
          setAnswerModel(null);
          setSubmittedQuery("");
          setQuery(question);
          setAnnouncement("Stopped. Your question is ready to edit.");
          return;
        }

        setAnswer(result.text);
        setAnswerModel(result.model ?? null);
        setOriginalAnswer(result.text);
        setDraft(result.text);
        // The backend saves the completed exchange under the same id as the request.
        setHistoryId(result.requestId);
        setPhase("answer");
        setAnnouncement("Answer ready");
      } catch (err) {
        if (requestIdRef.current !== requestId) return;
        requestIdRef.current = null;
        clearStopTimer();
        setStopping(false);
        setHistoryId(null);
        setError(normalizeAskError(err));
        setPhase("error");
      }
    },
    [
      query,
      backgroundMode,
      backgroundStarting,
      conversation,
      clearCopyTimer,
      clearStopTimer,
      clearSavedTimer,
    ],
  );

  const stop = useCallback(() => {
    const id = requestIdRef.current;
    if (!id || stopping) return;
    setStopping(true);
    void bridge.invoke<boolean>("cancel_request", { requestId: id }).catch(() => {});
    clearStopTimer();
    // The backend resolves the ask command as cancelled almost immediately. This guard covers
    // a lost IPC reply so Stop can never leave the palette stuck in "Stopping…".
    stopTimerRef.current = window.setTimeout(() => {
      if (requestIdRef.current !== id) return;
      requestIdRef.current = null;
      setStopping(false);
      setEngine(null);
      setActivities([]);
      setHistoryId(null);
      setPhase("idle");
      setAnswer("");
      setAnswerModel(null);
      setSubmittedQuery("");
      setQuery(submittedQuery);
      setAnnouncement("Stopped. Your question is ready to edit.");
    }, 1500);
  }, [stopping, submittedQuery, clearStopTimer]);

  const resetToIdle = useCallback(() => {
    clearStopTimer();
    clearCopyTimer();
    clearSavedTimer();
    requestIdRef.current = null;
    selectAllOnEditRef.current = false;
    setPhase("idle");
    setQuery("");
    setSubmittedQuery("");
    setAnswer("");
    setAnswerModel(null);
    setOriginalAnswer("");
    setHistoryId(null);
    setConversation(null);
    setEditing(false);
    setDraft("");
    setError(null);
    setStopping(false);
    setEngine(null);
    setActivities([]);
    setCopied(false);
    setCopyFailed(false);
    setSavedFlash(false);
    setAnnouncement("");
  }, [clearCopyTimer, clearStopTimer, clearSavedTimer]);

  const continueConversation = useCallback(() => {
    if (!historyId || !submittedQuery.trim()) return;
    clearStopTimer();
    clearCopyTimer();
    clearSavedTimer();
    requestIdRef.current = null;
    selectAllOnEditRef.current = false;
    setConversation({ parentId: historyId, question: submittedQuery });
    setPhase("idle");
    setQuery("");
    setSubmittedQuery("");
    setAnswer("");
    setAnswerModel(null);
    setOriginalAnswer("");
    setHistoryId(null);
    setEditing(false);
    setDraft("");
    setError(null);
    setStopping(false);
    setEngine(null);
    setActivities([]);
    setCopied(false);
    setCopyFailed(false);
    setSavedFlash(false);
    setAnnouncement("Continuing conversation. Type a follow-up.");
  }, [historyId, submittedQuery, clearCopyTimer, clearStopTimer, clearSavedTimer]);

  const editQuestion = useCallback(() => {
    clearCopyTimer();
    clearStopTimer();
    clearSavedTimer();
    selectAllOnEditRef.current = false;
    setPhase("idle");
    setQuery(submittedQuery);
    setSubmittedQuery("");
    setAnswer("");
    setAnswerModel(null);
    setOriginalAnswer("");
    setHistoryId(null);
    setEditing(false);
    setDraft("");
    setError(null);
    setStopping(false);
    setEngine(null);
    setActivities([]);
    setCopied(false);
    setCopyFailed(false);
    setSavedFlash(false);
    setAnnouncement("");
  }, [submittedQuery, clearCopyTimer, clearStopTimer, clearSavedTimer]);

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
      if (phase !== "answer" || editing) return;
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
    [phase, editing, answer, clearCopyTimer, clearSavedTimer],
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
      setSavedFlash(true);
      setAnnouncement("Changes saved");
      savedTimerRef.current = window.setTimeout(() => setSavedFlash(false), 1800);
      if (historyId) {
        // Keep the saved history entry in sync with the edited answer.
        void bridge
          .invoke("update_history_answer", { id: historyId, answer: draft })
          .catch((error) => console.warn("Wiri couldn't update history", error));
      }
    } else {
      setAnnouncement("No changes to save");
    }
  }, [editing, draft, answer, historyId, clearCopyTimer, clearSavedTimer]);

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

  // Global palette shortcuts:
  //  Esc → cancel editing if editing, otherwise dismiss.  Shortcuts come from Settings.
  //  Answer: Copy copies when nothing is selected; Edit starts in-place editing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      // Let an active IME finish/cancel composition before palette shortcuts react.
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        if (event.repeat) return;
        event.preventDefault();
        if (editing) cancelEditing();
        else hidePalette();
        return;
      }

      if (shortcutMatches(event, shortcuts.settings)) {
        event.preventDefault();
        openSettings();
        return;
      }

      if (phase !== "answer" || editing) return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA";
      if (isTyping) return;

      if (shortcutMatches(event, shortcuts.copy)) {
        const selection = window.getSelection()?.toString() ?? "";
        if (selection.trim().length > 0) return; // Let the browser copy the selection.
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
    phase,
    editing,
    shortcuts,
    hidePalette,
    openSettings,
    copyAnswer,
    beginEditing,
    cancelEditing,
  ]);

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    // Generating and displayed answers do not close on outside clicks (Rust also ignores blur in
    // those states); use the explicit X, Esc, or the global hotkey instead.
    if (phase === "answer" || phase === "thinking") return;
    if (event.target === event.currentTarget) hidePalette();
  };

  const startDrag = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, textarea, .hud-key, .paper-kbd")) return;
    void bridge.invoke("start_dragging").catch(() => {});
  };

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
        // Some WebView versions disallow setSelectionRange before first layout.
      }
      autosizeInput(current);
    });
  }, [query]);

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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
      // Esc layers: cancel editing first; a second Esc dismisses the palette.
      event.preventDefault();
      event.stopPropagation();
      cancelEditing();
      return;
    }
    if (shortcutMatches(event, shortcuts.copy)) {
      const element = event.currentTarget;
      if (element.selectionStart === element.selectionEnd) {
        // Nothing selected: the copy shortcut copies the whole (edited) answer.
        event.preventDefault();
        event.stopPropagation();
        void copyAnswer();
      }
      // With a selection, fall through to the native copy behavior.
      return;
    }
    if (shortcutMatches(event, shortcuts.save)) {
      event.preventDefault();
      event.stopPropagation();
      finishEditing();
    }
  };

  const currentCopyText = editing ? draft : answer;
  const edited = normalizeAnswer(editing ? draft : answer) !== normalizeAnswer(originalAnswer);
  const hasUnsavedEdits = editing && normalizeAnswer(draft) !== normalizeAnswer(answer);
  const copyLabel = copied ? "Copied" : copyFailed ? "Copy failed" : "Copy";
  const streaming = phase === "thinking";
  const showActivity = phase === "thinking" && engine === "opencode";
  const showPaper = (phase === "thinking" && answer.length > 0) || phase === "answer";
  const hudMode = phase === "idle" ? "idle" : phase === "thinking" ? "working" : phase === "error" ? "error" : "answer";
  const offersSettings = error ? errorOffersSettings(error) : false;
  const offersRetry = error ? errorOffersRetry(error) : false;

  return (
    <div className={`palette-stage palette-stage--${phase}`} ref={stageRef} onMouseDown={handleBackdropMouseDown}>
      {phase === "idle" && conversation && (
        <div className="conversation-context" role="status">
          <span className="conversation-context__label">Continuing</span>
          <span className="conversation-context__question" title={conversation.question}>
            {conversation.question}
          </span>
          <button
            type="button"
            className="conversation-context__clear"
            onClick={() => setConversation(null)}
            aria-label="Stop continuing conversation"
            title="Start a new conversation"
          >
            <X size={13} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>
      )}
      {/* ------------------------------------------------------------------ Ink HUD */}
      <div className={`hud hud--${hudMode}`} onMouseDown={startDrag}>
        {phase === "idle" ? (
          <>
            <div className="hud__mark" aria-hidden="true">
              <WiriMark size={22} dotColor="var(--hud-dot)" />
            </div>
            <textarea
              ref={inputRef}
              className="hud__input"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (backgroundError) setBackgroundError(null);
                autosizeInput(event.currentTarget);
              }}
              onKeyDown={handleInputKeyDown}
              rows={1}
              placeholder={conversation ? "Ask a follow-up…" : "Ask Wiri anything…"}
              aria-label={conversation ? "Ask a follow-up" : "Ask Wiri anything"}
              maxLength={MAX_PROMPT_CHARS}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="sentences"
              spellCheck={false}
              readOnly={backgroundStarting}
            />
            <div className="hud__controls">
              <button
                type="button"
                className="hud-icon-button"
                onClick={openSettings}
                title={`Settings (${formatHotkey(shortcuts.settings)})`}
                aria-label="Open settings"
                disabled={backgroundStarting}
              >
                <Settings2 size={16} strokeWidth={1.9} aria-hidden="true" />
              </button>
              <kbd className="hud-key" title="Press Esc to dismiss">
                esc
              </kbd>
              <button
                type="button"
                className="hud__send"
                aria-label={backgroundStarting ? "Sending" : "Ask Wiri"}
                title="Ask (Enter)"
                disabled={!query.trim() || backgroundMode === null || backgroundStarting}
                onClick={() => void submit()}
              >
                {backgroundStarting ? (
                  <LoaderCircle size={18} className="spin" aria-hidden="true" />
                ) : (
                  <ArrowUp size={19} strokeWidth={2.4} aria-hidden="true" />
                )}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="hud__mark" aria-hidden="true">
              <WiriMark
                size={21}
                dotColor={
                  phase === "thinking"
                    ? "var(--hud-dot-working)"
                    : phase === "error"
                      ? "var(--hud-dot-error)"
                      : "var(--hud-dot)"
                }
              />
            </div>
            <div className="hud__title-wrap">
              <span className="hud__eyebrow">
                {phase === "thinking" ? (stopping ? "Stopping…" : "Thinking…") : "You asked"}
              </span>
              <span className="hud__title" title={submittedQuery}>
                {submittedQuery}
              </span>
            </div>
            {phase === "thinking" ? (
              <>
                <Waveform bars={7} tone="cream" active={!stopping} />
                <button
                  type="button"
                  className="hud__stop"
                  onClick={stop}
                  disabled={stopping}
                  aria-label={stopping ? "Stopping" : "Stop generating"}
                  title="Stop generating (Esc)"
                >
                  {stopping ? (
                    <LoaderCircle size={15} className="spin" aria-hidden="true" />
                  ) : (
                    <Square size={10} fill="currentColor" strokeWidth={0} aria-hidden="true" />
                  )}
                </button>
              </>
            ) : (
              <kbd className="hud-key hud-key--rose" title="Press Esc to dismiss">
                esc
              </kbd>
            )}
          </>
        )}
      </div>

      {/* ------------------------------------------------------ Engine tool activity log */}
      {showActivity && (
        <section className="activity-card" aria-label="OpenCode activity" aria-live="polite">
          <header className="activity-head">
            <span className="activity-eyebrow">
              <WiriMark size={12} className="activity-eyebrow__mark" dotColor="var(--pine-text)" />
              Wiri · Activity
            </span>
            <span className="activity-engine">OpenCode</span>
          </header>
          <ul className="activity-list" ref={activityListRef}>
            {activities.map((activity) => {
              const Icon = activityIcon(activity.tool);
              const duration = formatActivityDuration(activity.durationMs);
              return (
                <li
                  key={activity.id}
                  className={`activity-row activity-row--${activity.status}`}
                >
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
      )}

      {/* ---------------------------------------------------- Paper answer (stream + final) */}
      {showPaper && (
        <section
          className={`paper-card${editing ? " is-editing" : ""}`}
          aria-label={streaming ? "Wiri is answering" : "Wiri's answer"}
          aria-busy={streaming || undefined}
        >
          <header className="paper-head" onMouseDown={startDrag}>
            <div className="paper-head__main">
              <span className="paper-eyebrow">
                <WiriMark size={13} className="paper-eyebrow__mark" dotColor="var(--pine-text)" />
                {editing ? "Wiri · Editing" : "Wiri · Answer"}
              </span>
              {!streaming && !editing && edited && (
                <span className="paper-chip paper-chip--edited">Edited</span>
              )}
              {!streaming && !editing && savedFlash && (
                <span className="paper-chip paper-chip--saved" role="status">
                  <Check size={11} strokeWidth={2.7} aria-hidden="true" />
                  Saved
                </span>
              )}
              {editing && hasUnsavedEdits && (
                <span
                  className="paper-edit-dot"
                  role="img"
                  aria-label="Unsaved changes"
                  title="Unsaved changes"
                />
              )}
            </div>
            <div className="paper-head__actions">
              {streaming ? (
                <span className="paper-writing" aria-hidden="true">
                  <Waveform compact bars={4} tone="warm" />
                  <span>Writing</span>
                </span>
              ) : editing ? (
                <>
                  <button
                    type="button"
                    className={`paper-copy${copied ? " is-success" : ""}${copyFailed ? " is-error" : ""}`}
                    onClick={() => void copyAnswer()}
                    disabled={!draft.trim()}
                    title="Copy edited answer"
                    aria-label={
                      copied ? "Edited answer copied" : copyFailed ? "Copy failed" : "Copy edited answer"
                    }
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
                <>
                  <button
                    type="button"
                    className={`paper-copy${copied ? " is-success" : ""}${copyFailed ? " is-error" : ""}`}
                    onClick={() => void copyAnswer()}
                    disabled={!currentCopyText.trim()}
                    title={`Copy answer (${formatHotkey(shortcuts.copy)})`}
                    aria-label={
                      copied ? "Answer copied" : copyFailed ? "Copy failed" : "Copy answer"
                    }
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
                  <button
                    type="button"
                    className="paper-icon-button"
                    onClick={() => void submit(submittedQuery)}
                    title="Regenerate answer"
                    aria-label="Regenerate answer"
                  >
                    <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
                  </button>
                </>
              )}
              {!streaming && (
                <button
                  type="button"
                  className="paper-icon-button"
                  onClick={hidePalette}
                  title="Close (Esc)"
                  aria-label="Close answer"
                >
                  <X size={16} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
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
                  className={`answer-content${streaming ? " is-streaming" : ""}`}
                  onClick={streaming ? undefined : handleAnswerClick}
                  title={streaming ? undefined : "Click to edit"}
                >
                  <MarkdownView markdown={answer} />
                </div>
              )}
            </div>
            <div className="paper-fade" aria-hidden="true" />
          </div>

          {!streaming && (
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
                      onClick={continueConversation}
                      disabled={!historyId}
                      title="Ask a follow-up using this answer as context"
                    >
                      <MessageSquarePlus size={14} strokeWidth={2} aria-hidden="true" />
                      Continue conversation
                    </button>
                    <button
                      type="button"
                      className="paper-action paper-action--soft"
                      onClick={resetToIdle}
                    >
                      <Plus size={14} strokeWidth={2.1} aria-hidden="true" />
                      Ask another
                    </button>
                  </div>
                </>
              )}
            </footer>
          )}
          {!streaming && <ModelNote model={answerModel} />}
        </section>
      )}

      {/* --------------------------------------------------------------- Error notice */}
      {phase === "error" && error && (
        <section className="paper-card paper-card--error" role="alert">
          <header className="paper-head" onMouseDown={startDrag}>
            <div className="paper-head__main">
              <span className="paper-eyebrow paper-eyebrow--error">
                <CircleAlert size={13} strokeWidth={2} aria-hidden="true" />
                Wiri · Notice
              </span>
            </div>
          </header>
          <div className="paper-body paper-body--error">
            <h2 className="error-title">{errorTitle(error.code)}</h2>
            <p className="error-message">{error.message}</p>
          </div>
          <footer className="paper-foot paper-foot--error">
            <button
              type="button"
              className={
                !offersSettings && !offersRetry
                  ? "paper-action paper-action--primary"
                  : "paper-action"
              }
              onClick={editQuestion}
            >
              <Pencil size={13} strokeWidth={1.9} aria-hidden="true" />
              Edit question
            </button>
            <span className="flex-spacer" />
            {offersSettings && (
              <button type="button" className="paper-action paper-action--soft" onClick={openSettings}>
                <Settings2 size={14} strokeWidth={1.9} aria-hidden="true" />
                Open settings
              </button>
            )}
            {offersRetry && (
              <button
                type="button"
                className="paper-action paper-action--primary"
                onClick={() => void submit(submittedQuery)}
              >
                <RotateCw size={13} strokeWidth={2.1} aria-hidden="true" />
                Try again
              </button>
            )}
          </footer>
        </section>
      )}

      {backgroundError && (
        <div className="hud-error" role="alert">
          <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
          <span>{backgroundError}</span>
        </div>
      )}

      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
