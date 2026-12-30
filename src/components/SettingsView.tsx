import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowLeft,
  Asterisk,
  Cable,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  History,
  KeyRound,
  Keyboard,
  LoaderCircle,
  Moon,
  Palette,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

import { bridge, copyTextToClipboard } from "../lib/bridge";
import { extractErrorMessage } from "../lib/errors";
import { filterHistory, formatHistoryDate } from "../lib/history";
import { formatHotkey, shortcutSignature } from "../lib/hotkey";
import { keyPlaceholder, settingsEqual, withProvider } from "../lib/settings";
import {
  DEFAULT_SYSTEM_PROMPT,
  EVENT_AUTOSTART_CHANGED,
  MAX_HISTORY_ENTRIES,
  MAX_SYSTEM_PROMPT_CHARS,
  PROVIDERS,
  providerMeta,
  SHORTCUT_DEFINITIONS,
  usageProviderName,
  type AutostartChanged,
  type Effort,
  type HistoryEntry,
  type Provider,
  type Settings,
  type SettingsInfo,
  type ShortcutSettingKey,
  type Theme,
  type TokenUsageSummary,
  type Verbosity,
} from "../lib/types";
import { HotkeyRecorder } from "./HotkeyRecorder";
import { MarkdownView } from "./MarkdownView";
import { WiriMark } from "./WiriMark";

const SECTION_IDS = ["provider", "appearance", "answers", "history", "usage", "shortcut"] as const;
type SectionId = (typeof SECTION_IDS)[number];

const THEME_OPTIONS: { id: Theme; label: string; description: string; icon: typeof Sun }[] = [
  {
    id: "light",
    label: "Light",
    description: "Warm paper, ink text",
    icon: Sun,
  },
  {
    id: "dark",
    label: "Dark",
    description: "Quiet charcoal, soft light",
    icon: Moon,
  },
];

const VERBOSITY_OPTIONS: { id: Verbosity; label: string; description: string }[] = [
  {
    id: "concise",
    label: "Concise",
    description: "Short and direct — ideal for quick lookups.",
  },
  {
    id: "balanced",
    label: "Balanced",
    description: "Clear structure with just enough detail.",
  },
  {
    id: "detailed",
    label: "Detailed",
    description: "More context, examples, and step-by-step help.",
  },
];

const EFFORT_OPTIONS: { id: Effort; label: string; description: string }[] = [
  {
    id: "auto",
    label: "Auto",
    description: "Leaves effort to the provider — safe for models without an effort control.",
  },
  {
    id: "low",
    label: "Low",
    description: "Faster, lighter reasoning with fewer tokens.",
  },
  {
    id: "medium",
    label: "Medium",
    description: "Balanced reasoning effort when the model supports it.",
  },
  {
    id: "high",
    label: "High",
    description: "More thorough reasoning for hard questions; can be slower and cost more.",
  },
];

function formatTokenCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Math.max(0, Math.round(value)).toLocaleString();
}

const TITLEBAR_DRAG_IGNORE = "button, a, input, textarea, select, [role='switch']";

function ProviderGlyph({ provider }: { provider: Provider }) {
  if (provider === "openai") return <Sparkles size={17} strokeWidth={1.9} aria-hidden="true" />;
  if (provider === "anthropic") return <Asterisk size={19} strokeWidth={2} aria-hidden="true" />;
  return <Cable size={17} strokeWidth={1.9} aria-hidden="true" />;
}

function formatTemperature(value: number): string {
  return value.toFixed(2);
}

/** Compact label for per-entry history buttons so long questions stay readable to screen readers. */
function historyEntryLabel(query: string): string {
  const compact = query.replace(/\s+/g, " ").trim();
  return compact.length > 80 ? `${compact.slice(0, 77)}…` : compact;
}

function SettingsSkeleton() {
  return (
    <div
      className="settings-layout settings-layout--loading"
      aria-label="Loading settings"
      role="status"
    >
      <aside className="settings-aside">
        <div className="skeleton skeleton--eyebrow" />
        <div className="skeleton skeleton--nav" />
        <div className="skeleton skeleton--nav" />
        <div className="skeleton skeleton--nav" />
        <div className="skeleton skeleton--nav" />
        <div className="skeleton skeleton--nav" />
        <div className="skeleton skeleton--nav" />
        <div className="skeleton skeleton--note" />
      </aside>
      <main className="settings-canvas">
        <div className="settings-content">
          <div className="skeleton skeleton--eyebrow" />
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--line skeleton--short" />
          <div className="skeleton skeleton--panel skeleton--tall" />
          <div className="skeleton skeleton--panel" />
        </div>
      </main>
    </div>
  );
}

export function SettingsView() {
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyBusy, setKeyBusy] = useState<"save" | "remove" | null>(null);
  const [keyFeedback, setKeyFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [keySaveError, setKeySaveError] = useState<string | null>(null);

  const [autostartNotice, setAutostartNotice] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<SectionId>("provider");

  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyActionError, setHistoryActionError] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState("");
  const [expandedHistory, setExpandedHistory] = useState<Set<string>>(new Set());
  const [copiedHistoryId, setCopiedHistoryId] = useState<string | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [historyBusy, setHistoryBusy] = useState<string | null>(null);

  const [usage, setUsage] = useState<TokenUsageSummary | null>(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [usageActionError, setUsageActionError] = useState<string | null>(null);
  const [confirmResetUsage, setConfirmResetUsage] = useState(false);
  const [usageBusy, setUsageBusy] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollLockRef = useRef(0);
  const activeRecordingRef = useRef<ShortcutSettingKey | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const copyHistoryTimerRef = useRef<number | null>(null);

  const handleRecordingChange = useCallback(
    (key: ShortcutSettingKey, recording: boolean) => {
      if (recording) activeRecordingRef.current = key;
      else if (activeRecordingRef.current === key) activeRecordingRef.current = null;
    },
    [],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await bridge.invoke<SettingsInfo>("get_settings");
      setInfo(response);
      setForm(response.settings);
      setKeyInput("");
      setShowKey(false);
      setKeyFeedback(null);
      setKeySaveError(null);
      setSaveError(null);
      setSavedNotice(false);
      setAutostartNotice(null);
      setActiveSection("provider");
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      });
    } catch (error) {
      setLoadError(extractErrorMessage(error, "Wiri couldn't load your settings."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // History loads independently so a history read error never blocks Settings itself.
  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const entries = await bridge.invoke<HistoryEntry[]>("get_history");
      setHistory(entries);
    } catch (error) {
      setHistoryError(extractErrorMessage(error, "Wiri couldn't load your history."));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const loadUsage = useCallback(async () => {
    setUsageLoading(true);
    setUsageError(null);
    try {
      const summary = await bridge.invoke<TokenUsageSummary>("get_usage");
      setUsage(summary);
    } catch (error) {
      setUsageError(extractErrorMessage(error, "Wiri couldn't load token usage."));
    } finally {
      setUsageLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  useEffect(() => {
    return () => {
      if (copyHistoryTimerRef.current !== null) window.clearTimeout(copyHistoryTimerRef.current);
    };
  }, []);

  // Escape hides the settings window, unless the shortcut recorder is capturing keys.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "Escape" || event.repeat) return;
      if (activeRecordingRef.current) return;
      event.preventDefault();
      void bridge.invoke("hide_window").catch(() => {});
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Tray → "Start with Windows" can change autostart while Settings is open. Keep the form's
  // toggle and saved baseline in sync without discarding other unsaved edits.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    bridge
      .listen<AutostartChanged>(EVENT_AUTOSTART_CHANGED, (payload) => {
        setForm((previous) =>
          previous ? { ...previous, launchAtLogin: payload.enabled } : previous,
        );
        setInfo((previous) =>
          previous
            ? {
                ...previous,
                settings: { ...previous.settings, launchAtLogin: payload.enabled },
              }
            : previous,
        );
        setAutostartNotice(payload.error);
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch((error) => console.warn("Wiri couldn't subscribe to startup changes", error));
    return () => {
      disposed = true;
      if (unlisten) unlisten();
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  const dirty = Boolean(info && form && !settingsEqual(form, info.settings));

  const clearSavedNotice = () => {
    if (savedNotice) setSavedNotice(false);
  };

  const updateForm = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setForm((previous) => (previous ? { ...previous, [key]: value } : previous));
    setSaveError(null);
    clearSavedNotice();
  };

  const validateShortcut = useCallback(
    (key: ShortcutSettingKey, candidate: string): string | null => {
      if (!form) return null;
      const signature = shortcutSignature(candidate);
      const conflict = SHORTCUT_DEFINITIONS.find(
        (definition) =>
          definition.key !== key && shortcutSignature(form[definition.key]) === signature,
      );
      return conflict
        ? `${conflict.label} already uses ${formatHotkey(candidate)}. Choose a different shortcut.`
        : null;
    },
    [form],
  );

  const selectProvider = (provider: Provider) => {
    if (!form || form.provider === provider) return;
    setForm(withProvider(form, provider));
    setKeyInput("");
    setShowKey(false);
    setKeyFeedback(null);
    setKeySaveError(null);
    setSaveError(null);
    clearSavedNotice();
  };

  const handleSaveKey = async () => {
    if (!form || !info || keyBusy) return;
    if (!info.keyringAvailable) return;
    const provider = form.provider;
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setKeyFeedback({ tone: "error", message: "Paste an API key first." });
      return;
    }
    setKeyBusy("save");
    setKeyFeedback(null);
    try {
      const next = await bridge.invoke<SettingsInfo>("set_api_key", {
        provider,
        apiKey: trimmed,
      });
      setInfo(next);
      setKeyInput("");
      setShowKey(false);
      setKeyFeedback({ tone: "success", message: "Key saved securely." });
    } catch (error) {
      setKeyFeedback({
        tone: "error",
        message: extractErrorMessage(error, "Wiri couldn't save that key."),
      });
    } finally {
      setKeyBusy(null);
    }
  };

  const handleRemoveKey = async () => {
    if (!form || !info || keyBusy) return;
    setKeyBusy("remove");
    setKeyFeedback(null);
    try {
      const next = await bridge.invoke<SettingsInfo>("clear_api_key", {
        provider: form.provider,
      });
      setInfo(next);
      setKeyInput("");
      setKeyFeedback({ tone: "success", message: "Key removed." });
    } catch (error) {
      setKeyFeedback({
        tone: "error",
        message: extractErrorMessage(error, "Wiri couldn't remove that key."),
      });
    } finally {
      setKeyBusy(null);
    }
  };

  const handleSave = async () => {
    if (!form || !info || saving || !dirty) return;
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    setKeySaveError(null);
    setAutostartNotice(null);
    try {
      const next = await bridge.invoke<SettingsInfo>("save_settings", { settings: form });
      setInfo(next);
      setForm(next.settings);
      setSavedNotice(true);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setSavedNotice(false), 3200);
    } catch (error) {
      setSaveError(extractErrorMessage(error, "Wiri couldn't save your settings."));
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    if (!info) return;
    setForm(info.settings);
    setSaveError(null);
    setSavedNotice(false);
    setAutostartNotice(null);
    setKeyInput("");
    setKeyFeedback(null);
    setKeySaveError(null);
  };

  const toggleHistoryEntry = (id: string) => {
    setExpandedHistory((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyHistory = async (entry: HistoryEntry) => {
    setHistoryActionError(null);
    const ok = await copyTextToClipboard(entry.answer);
    if (copyHistoryTimerRef.current !== null) {
      window.clearTimeout(copyHistoryTimerRef.current);
      copyHistoryTimerRef.current = null;
    }
    if (ok) {
      setCopiedHistoryId(entry.id);
      copyHistoryTimerRef.current = window.setTimeout(() => {
        setCopiedHistoryId(null);
        copyHistoryTimerRef.current = null;
      }, 1800);
    } else {
      setCopiedHistoryId(null);
      setHistoryActionError("Couldn't copy to the clipboard. Open the entry and select its text instead.");
    }
  };

  const handleDeleteHistoryEntry = async (id: string) => {
    if (historyBusy) return;
    setHistoryBusy(id);
    setHistoryActionError(null);
    try {
      const next = await bridge.invoke<HistoryEntry[]>("delete_history_entry", { id });
      setHistory(next);
      setExpandedHistory((previous) => {
        if (!previous.has(id)) return previous;
        const copy = new Set(previous);
        copy.delete(id);
        return copy;
      });
      setCopiedHistoryId((current) => (current === id ? null : current));
      if (next.length === 0) {
        setConfirmClearHistory(false);
        setHistoryFilter("");
      }
      // Deleting an entry can shrink the page without firing a scroll event; resync the nav.
      window.requestAnimationFrame(syncActiveSection);
    } catch (error) {
      setHistoryActionError(
        extractErrorMessage(error, "Wiri couldn't delete that history entry."),
      );
    } finally {
      setHistoryBusy(null);
    }
  };

  const handleClearHistory = async () => {
    if (historyBusy) return;
    setHistoryBusy("clear");
    setHistoryActionError(null);
    try {
      await bridge.invoke("clear_history");
      setHistory([]);
      setExpandedHistory(new Set());
      setCopiedHistoryId(null);
      setConfirmClearHistory(false);
      setHistoryFilter("");
      window.requestAnimationFrame(syncActiveSection);
    } catch (error) {
      setHistoryActionError(extractErrorMessage(error, "Wiri couldn't clear your history."));
    } finally {
      setHistoryBusy(null);
    }
  };

  const handleResetUsage = async () => {
    if (usageBusy) return;
    setUsageBusy(true);
    setUsageActionError(null);
    try {
      const summary = await bridge.invoke<TokenUsageSummary>("reset_usage");
      setUsage(summary);
      setConfirmResetUsage(false);
    } catch (error) {
      setUsageActionError(extractErrorMessage(error, "Wiri couldn't reset token usage."));
    } finally {
      setUsageBusy(false);
    }
  };

  const hideSettingsWindow = () => {
    void bridge.invoke("hide_window").catch((error) => {
      setSaveError(extractErrorMessage(error, "Wiri couldn't close the window."));
    });
  };

  const backToPalette = () => {
    void bridge.invoke("close_settings").catch((error) => {
      setSaveError(extractErrorMessage(error, "Wiri couldn't return to the palette."));
    });
  };

  const openUrl = (url: string) => {
    void bridge.invoke("open_external", { url }).catch((error) => {
      setKeySaveError(extractErrorMessage(error, "Wiri couldn't open your browser."));
    });
  };

  const handleTitlebarMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest(TITLEBAR_DRAG_IGNORE)) return;
    void bridge.invoke("start_dragging").catch(() => {});
  };

  const scrollToSection = (id: SectionId) => {
    setActiveSection(id);
    // Keep the clicked item highlighted while the smooth scroll is in flight.
    scrollLockRef.current = Date.now() + 650;
    const target = document.getElementById(id);
    if (!target) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  };

  const syncActiveSection = () => {
    const container = scrollRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    const probe = Math.min(200, container.clientHeight * 0.35);
    let current: SectionId = "provider";
    for (const id of SECTION_IDS) {
      const element = document.getElementById(id);
      if (!element) continue;
      const relativeTop = element.getBoundingClientRect().top - containerTop;
      if (relativeTop <= probe) current = id;
    }
    // The final section may never reach the top probe when the content is short. Only promote
    // it near the bottom when its heading is actually in the upper half of the viewport.
    const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 8;
    if (atBottom) {
      const lastId = SECTION_IDS[SECTION_IDS.length - 1];
      const last = document.getElementById(lastId);
      if (last) {
        const relativeTop = last.getBoundingClientRect().top - containerTop;
        if (relativeTop <= container.clientHeight * 0.55) current = lastId;
      }
    }
    setActiveSection(current);
  };

  const handleScroll = () => {
    if (Date.now() < scrollLockRef.current) return;
    syncActiveSection();
  };

  const meta = form ? providerMeta(form.provider) : PROVIDERS[0];
  const keyConfigured = Boolean(form && info?.keysConfigured[form.provider]);
  const selectedVerbosity =
    VERBOSITY_OPTIONS.find((option) => option.id === form?.verbosity) ?? VERBOSITY_OPTIONS[1];
  const selectedEffort =
    EFFORT_OPTIONS.find((option) => option.id === form?.effort) ?? EFFORT_OPTIONS[0];
  const visibleHistory = filterHistory(history, historyFilter);

  const saveStatus = (() => {
    if (saveError) {
      return (
        <div className="savebar__status is-error" role="alert">
          <CircleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>{saveError}</span>
        </div>
      );
    }
    if (savedNotice) {
      return (
        <div className="savebar__status is-success" role="status">
          <CheckCircle2 size={14} strokeWidth={2} aria-hidden="true" />
          <span>Changes saved</span>
        </div>
      );
    }
    if (dirty) {
      return (
        <div className="savebar__status is-dirty" role="status">
          <span className="unsaved-dot" aria-hidden="true" />
          <span>Unsaved changes</span>
        </div>
      );
    }
    return (
      <div className="savebar__status" role="status">
        <span>All changes saved</span>
      </div>
    );
  })();

  return (
    <div className="settings-stage">
      <div className="settings-window" role="dialog" aria-label="Wiri settings">
        <header className="titlebar" onMouseDown={handleTitlebarMouseDown}>
          <div className="titlebar__brand">
            <span className="titlebar__logo" aria-hidden="true">
              <WiriMark size={17} dotColor="var(--apricot)" />
            </span>
            <span className="titlebar__name">Wiri</span>
          </div>
          <div className="titlebar__controls">
            <button
              type="button"
              className="titlebar__close"
              onClick={hideSettingsWindow}
              aria-label="Close settings"
              title="Close (Esc)"
            >
              <X size={17} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </div>
        </header>

        {loading && <SettingsSkeleton />}

        {!loading && loadError && (
          <div className="settings-fatal" role="alert">
            <div className="settings-fatal__icon" aria-hidden="true">
              <CircleAlert size={22} />
            </div>
            <h2>Couldn't load settings</h2>
            <p>{loadError}</p>
            <div className="settings-fatal__actions">
              <button
                type="button"
                className="paper-action paper-action--soft"
                onClick={() => void bridge.invoke("hide_window").catch(() => {})}
              >
                Close
              </button>
              <button type="button" className="primary-button" onClick={() => void load()}>
                Try again
              </button>
            </div>
          </div>
        )}

        {!loading && !loadError && form && info && (
          <div className="settings-layout">
            <aside className="settings-aside">
              <nav className="settings-nav" aria-label="Settings sections">
                <span className="aside-label">Settings</span>
                <button
                  type="button"
                  className={`settings-nav__item${activeSection === "provider" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("provider")}
                  aria-current={activeSection === "provider" ? "true" : undefined}
                >
                  <Sparkles size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>AI provider</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav__item${activeSection === "appearance" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("appearance")}
                  aria-current={activeSection === "appearance" ? "true" : undefined}
                >
                  <Palette size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>Appearance</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav__item${activeSection === "answers" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("answers")}
                  aria-current={activeSection === "answers" ? "true" : undefined}
                >
                  <SlidersHorizontal size={16} strokeWidth={1.8} aria-hidden="true" />
                  <span>Answers</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav__item${activeSection === "history" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("history")}
                  aria-current={activeSection === "history" ? "true" : undefined}
                >
                  <History size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>History</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav__item${activeSection === "usage" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("usage")}
                  aria-current={activeSection === "usage" ? "true" : undefined}
                >
                  <Gauge size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>Token usage</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav__item${activeSection === "shortcut" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("shortcut")}
                  aria-current={activeSection === "shortcut" ? "true" : undefined}
                >
                  <Keyboard size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>Shortcuts &amp; startup</span>
                </button>
              </nav>

              <div className="aside-bottom">
                <div className="aside-note">
                  <span className="aside-note__eyebrow">
                    <span className="aside-note__dot" aria-hidden="true" />
                    Wiri for Windows
                  </span>
                  <p className="aside-note__quote">
                    Ask, <em>don't hunt.</em>
                  </p>
                  <p className="aside-note__copy">
                    One shortcut, a calm answer, and straight back to what you were doing.
                  </p>
                </div>
                <button type="button" className="back-button" onClick={backToPalette}>
                  <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
                  Back to Wiri
                </button>
                <div className="aside-version">
                  <span>Wiri v{info.version}</span>
                  <span className="aside-version__dot" aria-hidden="true" />
                  <span>Windows</span>
                </div>
              </div>
            </aside>

            <main className="settings-canvas">
              <div className="settings-scroll" ref={scrollRef} onScroll={handleScroll}>
                <div className="settings-content">
                  <header className="settings-hero">
                    <p className="eyebrow">Preferences</p>
                    <h1>Settings</h1>
                    <p className="settings-hero__copy">
                      Connect a model, tune how Wiri answers, and choose how it shows up.
                    </p>
                  </header>

                  {/* ---------------------------------------------------------------- Provider */}
                  <section id="provider" className="settings-section" aria-labelledby="provider-heading">
                    <div className="section-heading">
                      <h2 id="provider-heading">AI provider</h2>
                      <p>Use OpenCode when available, or connect a provider API directly.</p>
                    </div>

                    <div className="well">
                      <div className="well-row well-row--top">
                        <div className="well-row__text">
                          <div className="field__label-row">
                            <span className="field-label" id="opencode-label">
                              Use OpenCode CLI
                            </span>
                            <div className="field__label-side">
                              {info.opencode.available ? (
                                <span
                                  className="status-chip"
                                  title={info.opencode.path ?? undefined}
                                >
                                  <CheckCircle2 size={12} strokeWidth={2.2} aria-hidden="true" />
                                  Detected
                                </span>
                              ) : (
                                <span className="optional-chip">Not found</span>
                              )}
                            </div>
                          </div>
                          <p className="field-hint">
                            {form.useOpencode
                              ? info.opencode.available
                                ? "Uses the installed OpenCode CLI with Wiri's no-edit agent for tool calling and web search."
                                : "No OpenCode CLI found, so answers fall back to the provider API below. Install OpenCode CLI to enable agent tools."
                              : "Answers use the provider API below. Turn this on to use OpenCode when it is installed."}
                          </p>
                        </div>
                        <div className="well-row__control well-row__control--end">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={form.useOpencode}
                            aria-labelledby="opencode-label"
                            className={`switch${form.useOpencode ? " is-on" : ""}`}
                            onClick={() => updateForm("useOpencode", !form.useOpencode)}
                          >
                            <span className="switch__thumb" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {form.useOpencode && (
                        <div className="well-row">
                          <div className="well-row__text">
                            <label className="field-label" htmlFor="opencode-model-input">
                              OpenCode model
                              <span className="optional-chip">Optional</span>
                            </label>
                            <p className="field-hint">
                              Provider/model passed as{" "}
                              <code className="inline-code">--model</code> (for example{" "}
                              <code className="inline-code">openrouter/anthropic/claude-sonnet-4</code>).{" "}
                              Leave blank to use OpenCode&apos;s configured default; see{" "}
                              <code className="inline-code">opencode models</code>.
                            </p>
                          </div>
                          <div className="well-row__control">
                            <div className="input-shell">
                              <Sparkles
                                size={15}
                                strokeWidth={1.8}
                                aria-hidden="true"
                                className="input-shell__icon"
                              />
                              <input
                                id="opencode-model-input"
                                type="text"
                                value={form.opencodeModel}
                                onChange={(event) =>
                                  updateForm("opencodeModel", event.target.value)
                                }
                                placeholder="OpenCode default model"
                                spellCheck={false}
                                autoComplete="off"
                                autoCapitalize="off"
                                maxLength={200}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="well-block">
                        <span className="field-label" id="provider-label">
                          Provider
                        </span>
                        <div
                          className="provider-grid"
                          role="radiogroup"
                          aria-labelledby="provider-label"
                        >
                          {PROVIDERS.map((provider) => {
                            const active = form.provider === provider.id;
                            const configured = Boolean(info.keysConfigured[provider.id]);
                            const stateLabel =
                              provider.id === "openai_compatible"
                                ? configured
                                  ? "Key saved"
                                  : "Key optional"
                                : configured
                                  ? "Key ready"
                                  : "Needs a key";
                            return (
                              <button
                                key={provider.id}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                className={`provider-card${active ? " is-active" : ""}`}
                                onClick={() => selectProvider(provider.id)}
                              >
                                <span className="provider-card__top">
                                  <span
                                    className={`provider-glyph provider-glyph--${provider.id}`}
                                    aria-hidden="true"
                                  >
                                    <ProviderGlyph provider={provider.id} />
                                  </span>
                                  {active && (
                                    <span className="provider-check" aria-hidden="true">
                                      <Check size={11} strokeWidth={2.8} />
                                    </span>
                                  )}
                                </span>
                                <span className="provider-card__name">{provider.name}</span>
                                <span className="provider-card__tagline">{provider.tagline}</span>
                                <span
                                  className={`provider-card__meta${configured ? " is-ready" : ""}`}
                                >
                                  {stateLabel}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="well-row">
                        <div className="well-row__text">
                          <label className="field-label" htmlFor="model-input">
                            Model
                          </label>
                          <p className="field-hint">
                            {meta.modelHint}. Must match a model your account can use.
                          </p>
                        </div>
                        <div className="well-row__control">
                          <div className="input-shell">
                            <Sparkles
                              size={15}
                              strokeWidth={1.8}
                              aria-hidden="true"
                              className="input-shell__icon"
                            />
                            <input
                              id="model-input"
                              type="text"
                              value={form.model}
                              onChange={(event) => updateForm("model", event.target.value)}
                              placeholder={meta.defaultModel}
                              spellCheck={false}
                              autoComplete="off"
                              autoCapitalize="off"
                              maxLength={200}
                            />
                          </div>
                        </div>
                      </div>

                      {form.provider === "openai_compatible" && (
                        <div className="well-row">
                          <div className="well-row__text">
                            <label className="field-label" htmlFor="base-url-input">
                              Base URL
                            </label>
                            <p className="field-hint">
                              Point Wiri at any OpenAI-compatible server. It appends{" "}
                              <code className="inline-code">/chat/completions</code> for you.
                            </p>
                          </div>
                          <div className="well-row__control">
                            <div className="input-shell">
                              <Cable
                                size={15}
                                strokeWidth={1.8}
                                aria-hidden="true"
                                className="input-shell__icon"
                              />
                              <input
                                id="base-url-input"
                                type="url"
                                value={form.baseUrl}
                                onChange={(event) => updateForm("baseUrl", event.target.value)}
                                placeholder={meta.defaultBaseUrl}
                                spellCheck={false}
                                autoComplete="off"
                                autoCapitalize="off"
                                maxLength={2048}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="well-block">
                        <div className="field__label-row">
                          <label className="field-label" htmlFor="api-key-input">
                            API key
                            {meta.keyOptional && (
                              <span className="optional-chip">Optional for local servers</span>
                            )}
                          </label>
                          <div className="field__label-side">
                            {keyConfigured && (
                              <span className="status-chip">
                                <CheckCircle2 size={12} strokeWidth={2.2} aria-hidden="true" />
                                {info.keyringAvailable ? "Saved" : "From environment"}
                              </span>
                            )}
                            {meta.keysUrl && (
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => openUrl(meta.keysUrl as string)}
                              >
                                Get a key
                                <ExternalLink size={11} strokeWidth={1.9} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="key-row">
                          <div className="input-shell input-shell--key">
                            <KeyRound
                              size={15}
                              strokeWidth={1.8}
                              aria-hidden="true"
                              className="input-shell__icon"
                            />
                            <input
                              id="api-key-input"
                              type={showKey ? "text" : "password"}
                              value={keyInput}
                              onChange={(event) => {
                                setKeyInput(event.target.value);
                                setKeyFeedback(null);
                                setKeySaveError(null);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void handleSaveKey();
                                }
                              }}
                              placeholder={
                                info.keyringAvailable
                                  ? keyPlaceholder(keyConfigured)
                                  : keyConfigured
                                    ? "Using WIRI_API_KEY from the environment"
                                    : "Secure storage is unavailable on this system"
                              }
                              disabled={!info.keyringAvailable}
                              spellCheck={false}
                              autoComplete="off"
                              autoCapitalize="off"
                              maxLength={512}
                              aria-describedby="api-key-help"
                            />
                            <button
                              type="button"
                              className="input-icon-button"
                              onClick={() => setShowKey((visible) => !visible)}
                              aria-label={showKey ? "Hide API key" : "Show API key"}
                              title={showKey ? "Hide key" : "Show key"}
                              disabled={!info.keyringAvailable || !keyInput}
                            >
                              {showKey ? (
                                <EyeOff size={15} strokeWidth={1.8} aria-hidden="true" />
                              ) : (
                                <Eye size={15} strokeWidth={1.8} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                          <button
                            type="button"
                            className="secondary-button key-save-button"
                            onClick={() => void handleSaveKey()}
                            disabled={
                              !info.keyringAvailable || !keyInput.trim() || keyBusy !== null
                            }
                          >
                            {keyBusy === "save" && (
                              <LoaderCircle size={14} className="spin" aria-hidden="true" />
                            )}
                            {keyConfigured ? "Replace key" : "Save key"}
                          </button>
                        </div>

                        <div className="field__foot">
                          <p className="field-hint" id="api-key-help">
                            {info.keyringAvailable ? (
                              keyConfigured ? (
                                <>Stored in Windows Credential Manager. Wiri never shows it again.</>
                              ) : meta.keyOptional ? (
                                <>Optional for local servers like Ollama. Stored in Windows Credential Manager if provided.</>
                              ) : (
                                <>Stored in Windows Credential Manager — never in settings files.</>
                              )
                            ) : (
                              <>
                                Secure key storage needs Windows Credential Manager. For local
                                development, set <code className="inline-code">WIRI_API_KEY</code>{" "}
                                in your environment.
                              </>
                            )}
                          </p>
                          {info.keyringAvailable && keyConfigured && (
                            <button
                              type="button"
                              className="text-button text-button--danger"
                              onClick={() => void handleRemoveKey()}
                              disabled={keyBusy !== null}
                            >
                              {keyBusy === "remove" ? (
                                <LoaderCircle size={13} className="spin" aria-hidden="true" />
                              ) : (
                                <Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
                              )}
                              Remove
                            </button>
                          )}
                        </div>

                        {keyFeedback && (
                          <p
                            className={`inline-feedback inline-feedback--${keyFeedback.tone}`}
                            role="status"
                          >
                            {keyFeedback.tone === "success" ? (
                              <CheckCircle2 size={14} strokeWidth={2.1} aria-hidden="true" />
                            ) : (
                              <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
                            )}
                            {keyFeedback.message}
                          </p>
                        )}
                        {keySaveError && (
                          <p className="inline-feedback inline-feedback--error" role="alert">
                            <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
                            {keySaveError}
                          </p>
                        )}
                      </div>
                    </div>
                  </section>

                  {/* -------------------------------------------------------------- Appearance */}
                  <section
                    id="appearance"
                    className="settings-section"
                    aria-labelledby="appearance-heading"
                  >
                    <div className="section-heading">
                      <h2 id="appearance-heading">Appearance</h2>
                      <p>Keep the ask box and answer card in the same theme.</p>
                    </div>

                    <div className="well">
                      <div className="well-row well-row--top">
                        <div className="well-row__text">
                          <span className="field-label" id="theme-label">
                            Theme
                          </span>
                          <p className="field-hint">
                            Both the command box and its answer follow this choice. Saved with
                            your other settings.
                          </p>
                        </div>
                        <div className="well-row__control">
                          <div
                            className="theme-grid"
                            role="radiogroup"
                            aria-labelledby="theme-label"
                          >
                            {THEME_OPTIONS.map((option) => {
                              const active = form.theme === option.id;
                              const Icon = option.icon;
                              return (
                                <button
                                  key={option.id}
                                  type="button"
                                  role="radio"
                                  aria-checked={active}
                                  className={`theme-card${active ? " is-active" : ""}`}
                                  onClick={() => updateForm("theme", option.id)}
                                >
                                  <span
                                    className={`theme-preview theme-preview--${option.id}`}
                                    aria-hidden="true"
                                  >
                                    <span className="theme-preview__hud">
                                      <span className="theme-preview__mark">
                                        <WiriMark size={11} dotColor="var(--apricot)" />
                                      </span>
                                      <span className="theme-preview__line" />
                                      <span className="theme-preview__send" />
                                    </span>
                                    <span className="theme-preview__card">
                                      <span className="theme-preview__eyebrow" />
                                      <span className="theme-preview__text" />
                                      <span className="theme-preview__text theme-preview__text--short" />
                                    </span>
                                  </span>
                                  <span className="theme-card__top">
                                    <span className="theme-card__name">
                                      <Icon size={13} strokeWidth={2} aria-hidden="true" />
                                      {option.label}
                                    </span>
                                    {active && (
                                      <span className="provider-check" aria-hidden="true">
                                        <Check size={10} strokeWidth={2.8} />
                                      </span>
                                    )}
                                  </span>
                                  <span className="theme-card__hint">{option.description}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* ----------------------------------------------------------------- Answers */}
                  <section id="answers" className="settings-section" aria-labelledby="answers-heading">
                    <div className="section-heading">
                      <h2 id="answers-heading">Answers</h2>
                      <p>Shape Wiri's voice, depth, and creativity.</p>
                    </div>

                    <div className="well">
                      <div className="well-block">
                        <div className="field__label-row">
                          <label className="field-label" htmlFor="system-prompt-input">
                            System prompt
                            <span className="optional-chip">Optional</span>
                          </label>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => updateForm("systemPrompt", DEFAULT_SYSTEM_PROMPT)}
                            disabled={form.systemPrompt === DEFAULT_SYSTEM_PROMPT}
                          >
                            Use default
                          </button>
                        </div>
                        <textarea
                          id="system-prompt-input"
                          className="settings-textarea"
                          value={form.systemPrompt}
                          onChange={(event) => updateForm("systemPrompt", event.target.value)}
                          rows={3}
                          maxLength={MAX_SYSTEM_PROMPT_CHARS}
                          placeholder="Tell Wiri who it is and how it should answer. Leave blank for the default style."
                          spellCheck
                        />
                        <div className="field__foot">
                          <p className="field-hint">
                            Sets Wiri's tone and rules for every question. Wiri adds a short
                            formatting note based on your verbosity choice.
                          </p>
                          <span className="char-count" aria-hidden="true">
                            {form.systemPrompt.length.toLocaleString()}/
                            {MAX_SYSTEM_PROMPT_CHARS.toLocaleString()}
                          </span>
                        </div>
                      </div>

                      <div className="well-row">
                        <div className="well-row__text">
                          <span className="field-label" id="verbosity-label">
                            Answer verbosity
                          </span>
                          <p className="field-hint">{selectedVerbosity.description}</p>
                        </div>
                        <div className="well-row__control">
                          <div
                            className="segmented"
                            role="radiogroup"
                            aria-labelledby="verbosity-label"
                          >
                            {VERBOSITY_OPTIONS.map((option) => (
                              <button
                                key={option.id}
                                type="button"
                                role="radio"
                                aria-checked={form.verbosity === option.id}
                                className={`segmented__option${form.verbosity === option.id ? " is-active" : ""}`}
                                onClick={() => updateForm("verbosity", option.id)}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="well-row">
                        <div className="well-row__text">
                          <span className="field-label" id="effort-label">
                            Model effort
                          </span>
                          <p className="field-hint">{selectedEffort.description}</p>
                        </div>
                        <div className="well-row__control">
                          <div
                            className="segmented segmented--four"
                            role="radiogroup"
                            aria-labelledby="effort-label"
                          >
                            {EFFORT_OPTIONS.map((option) => (
                              <button
                                key={option.id}
                                type="button"
                                role="radio"
                                aria-checked={form.effort === option.id}
                                className={`segmented__option${form.effort === option.id ? " is-active" : ""}`}
                                onClick={() => updateForm("effort", option.id)}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="well-row">
                        <div className="well-row__text">
                          <span className="field-label" id="background-answers-label">
                            Background answers
                          </span>
                          <p className="field-hint">
                            {form.backgroundAnswers
                              ? "Closes the input as soon as you press Enter and sends a Windows notification when the answer is ready. Click the notification to reopen the answer card."
                              : "Waits in the palette while generating and shows the answer inline. Clicking away keeps the window open; close it with the X button or Esc."}
                          </p>
                        </div>
                        <div className="well-row__control well-row__control--end">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={form.backgroundAnswers}
                            aria-labelledby="background-answers-label"
                            className={`switch${form.backgroundAnswers ? " is-on" : ""}`}
                            onClick={() =>
                              updateForm("backgroundAnswers", !form.backgroundAnswers)
                            }
                          >
                            <span className="switch__thumb" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <div className="well-row">
                        <div className="well-row__text">
                          <label className="field-label" htmlFor="temperature-input">
                            Temperature
                          </label>
                          <p className="field-hint">
                            Lower values feel focused and consistent; higher values feel more
                            varied.
                          </p>
                        </div>
                        <div className="well-row__control">
                          <div className="range-head" aria-hidden="true">
                            <span>Precise</span>
                            <span className="value-badge">
                              {formatTemperature(form.temperature)}
                            </span>
                            <span>Creative</span>
                          </div>
                          <input
                            id="temperature-input"
                            className="range-input"
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={form.temperature}
                            onChange={(event) =>
                              updateForm("temperature", Number(event.target.value))
                            }
                            aria-valuetext={`${formatTemperature(form.temperature)} out of 1`}
                            style={
                              {
                                "--range-progress": `${(form.temperature / 1) * 100}%`,
                              } as CSSProperties
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* ------------------------------------------------------------------ History */}
                  <section id="history" className="settings-section" aria-labelledby="history-heading">
                    <div className="section-heading section-heading--split">
                      <div>
                        <h2 id="history-heading">History</h2>
                        <p>Your recent questions and answers, saved locally on this PC.</p>
                      </div>
                      {!historyLoading && !historyError && history.length > 0 && (
                        <div className="history-heading__actions">
                          {confirmClearHistory ? (
                            <>
                              <span className="history-confirm">
                                Delete all {history.length}?
                              </span>
                              <button
                                type="button"
                                className="text-button text-button--danger"
                                onClick={() => void handleClearHistory()}
                                disabled={historyBusy !== null}
                              >
                                {historyBusy === "clear" ? (
                                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                                ) : (
                                  <Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
                                )}
                                Delete all
                              </button>
                              <button
                                type="button"
                                className="text-button"
                                onClick={() => setConfirmClearHistory(false)}
                                disabled={historyBusy === "clear"}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="link-button link-button--danger"
                              onClick={() => {
                                setHistoryActionError(null);
                                setConfirmClearHistory(true);
                              }}
                            >
                              Clear all
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="well history-well">
                      {historyLoading && (
                        <div className="history-empty" role="status">
                          Loading history…
                        </div>
                      )}

                      {!historyLoading && historyError && (
                        <div className="history-empty history-empty--error" role="alert">
                          <CircleAlert size={20} strokeWidth={1.8} aria-hidden="true" />
                          <span>{historyError}</span>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => void loadHistory()}
                          >
                            Try again
                          </button>
                        </div>
                      )}

                      {!historyLoading && !historyError && history.length === 0 && (
                        <div className="history-empty">
                          <History size={22} strokeWidth={1.6} aria-hidden="true" />
                          <strong>No history yet</strong>
                          <span>Completed questions and answers will appear here.</span>
                        </div>
                      )}

                      {!historyLoading && !historyError && history.length > 0 && (
                        <>
                          <div className="history-toolbar">
                            <div className="input-shell history-search">
                              <Search
                                size={15}
                                strokeWidth={1.8}
                                aria-hidden="true"
                                className="input-shell__icon"
                              />
                              <input
                                type="search"
                                value={historyFilter}
                                onChange={(event) => setHistoryFilter(event.target.value)}
                                placeholder="Search questions and answers…"
                                aria-label="Search history"
                                autoComplete="off"
                                spellCheck={false}
                              />
                              {historyFilter && (
                                <button
                                  type="button"
                                  className="input-icon-button"
                                  onClick={() => setHistoryFilter("")}
                                  aria-label="Clear history search"
                                  title="Clear search"
                                >
                                  <X size={14} strokeWidth={2} aria-hidden="true" />
                                </button>
                              )}
                            </div>
                            <span className="history-count">
                              {visibleHistory.length === history.length
                                ? `${history.length} ${history.length === 1 ? "entry" : "entries"}`
                                : `${visibleHistory.length} of ${history.length}`}
                            </span>
                          </div>

                          {historyActionError && (
                            <p
                              className="inline-feedback inline-feedback--error history-action-error"
                              role="alert"
                            >
                              <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
                              {historyActionError}
                            </p>
                          )}

                          {visibleHistory.length === 0 ? (
                            <div className="history-empty history-empty--filter">
                              <span>No entries match “{historyFilter.trim()}”.</span>
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => setHistoryFilter("")}
                              >
                                Clear search
                              </button>
                            </div>
                          ) : (
                            <ul className="history-list">
                              {visibleHistory.map((entry) => {
                                const expanded = expandedHistory.has(entry.id);
                                const copied = copiedHistoryId === entry.id;
                                const busy = historyBusy === entry.id;
                                const label = historyEntryLabel(entry.query);
                                return (
                                  <li
                                    key={entry.id}
                                    className={`history-item${expanded ? " is-open" : ""}`}
                                  >
                                    <div className="history-item__row">
                                      <button
                                        type="button"
                                        className="history-item__toggle"
                                        onClick={() => toggleHistoryEntry(entry.id)}
                                        aria-expanded={expanded}
                                      >
                                        <span
                                          className="history-item__chevron"
                                          aria-hidden="true"
                                        >
                                          <ChevronDown size={16} strokeWidth={2} />
                                        </span>
                                        <span className="history-item__summary">
                                          <span className="history-item__query">
                                            {entry.query}
                                          </span>
                                          <span className="history-item__meta">
                                            <span>
                                              {formatHistoryDate(
                                                entry.updatedAt ?? entry.createdAt,
                                              )}
                                            </span>
                                            {entry.updatedAt !== null && (
                                              <>
                                                <span className="dot" aria-hidden="true">
                                                  ·
                                                </span>
                                                <span>Edited</span>
                                              </>
                                            )}
                                          </span>
                                        </span>
                                      </button>
                                      <div className="history-item__actions">
                                        <button
                                          type="button"
                                          className={`history-icon-button${copied ? " is-success" : ""}`}
                                          onClick={() => void handleCopyHistory(entry)}
                                          title={copied ? "Copied" : "Copy answer"}
                                          aria-label={
                                            copied ? `Answer copied: ${label}` : `Copy answer: ${label}`
                                          }
                                        >
                                          {copied ? (
                                            <Check size={15} strokeWidth={2.5} aria-hidden="true" />
                                          ) : (
                                            <Copy size={15} strokeWidth={1.8} aria-hidden="true" />
                                          )}
                                        </button>
                                        <button
                                          type="button"
                                          className="history-icon-button history-icon-button--danger"
                                          onClick={() => void handleDeleteHistoryEntry(entry.id)}
                                          disabled={historyBusy !== null}
                                          title="Delete entry"
                                          aria-label={`Delete history entry: ${label}`}
                                        >
                                          {busy ? (
                                            <LoaderCircle
                                              size={15}
                                              className="spin"
                                              aria-hidden="true"
                                            />
                                          ) : (
                                            <Trash2 size={15} strokeWidth={1.8} aria-hidden="true" />
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                    {expanded && (
                                      <div className="history-item__body">
                                        <div className="history-item__answer">
                                          <MarkdownView markdown={entry.answer} />
                                        </div>
                                      </div>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                          {historyBusy === "clear" && (
                            <span className="sr-only" role="status">
                              Clearing history…
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <p className="field-hint history-footnote">
                      Completed answers are saved automatically. Up to {MAX_HISTORY_ENTRIES} recent
                      entries stay on this PC.
                    </p>
                  </section>

                  {/* ------------------------------------------------------------- Token usage */}
                  <section id="usage" className="settings-section" aria-labelledby="usage-heading">
                    <div className="section-heading section-heading--split">
                      <div>
                        <h2 id="usage-heading">Token usage</h2>
                        <p>Tokens reported by your AI providers across completed answers.</p>
                      </div>
                      {!usageLoading && !usageError && usage && usage.requests > 0 && (
                        <div className="usage-heading__actions">
                          {confirmResetUsage ? (
                            <>
                              <span className="history-confirm">Reset all usage?</span>
                              <button
                                type="button"
                                className="text-button text-button--danger"
                                onClick={() => void handleResetUsage()}
                                disabled={usageBusy}
                              >
                                {usageBusy ? (
                                  <LoaderCircle size={13} className="spin" aria-hidden="true" />
                                ) : (
                                  <Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
                                )}
                                Reset
                              </button>
                              <button
                                type="button"
                                className="text-button"
                                onClick={() => setConfirmResetUsage(false)}
                                disabled={usageBusy}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="link-button link-button--danger"
                              onClick={() => {
                                setUsageActionError(null);
                                setConfirmResetUsage(true);
                              }}
                            >
                              Reset usage
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {usageLoading && (
                      <div className="well usage-well">
                        <div className="history-empty" role="status">
                          Loading token usage…
                        </div>
                      </div>
                    )}

                    {!usageLoading && usageError && (
                      <div className="well usage-well">
                        <div className="history-empty history-empty--error" role="alert">
                          <CircleAlert size={20} strokeWidth={1.8} aria-hidden="true" />
                          <span>{usageError}</span>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => void loadUsage()}
                          >
                            Try again
                          </button>
                        </div>
                      </div>
                    )}

                    {!usageLoading && !usageError && usage && (
                      <>
                        <div className="usage-grid">
                          <div className="usage-stat usage-stat--primary">
                            <span className="usage-stat__label">Total tokens</span>
                            <strong className="usage-stat__value">
                              {formatTokenCount(usage.totalTokens)}
                            </strong>
                            <span className="usage-stat__hint">Input + output</span>
                          </div>
                          <div className="usage-stat">
                            <span className="usage-stat__label">Input tokens</span>
                            <strong className="usage-stat__value">
                              {formatTokenCount(usage.inputTokens)}
                            </strong>
                            <span className="usage-stat__hint">Sent to the model</span>
                          </div>
                          <div className="usage-stat">
                            <span className="usage-stat__label">Output tokens</span>
                            <strong className="usage-stat__value">
                              {formatTokenCount(usage.outputTokens)}
                            </strong>
                            <span className="usage-stat__hint">Generated by the model</span>
                          </div>
                          <div className="usage-stat">
                            <span className="usage-stat__label">Requests</span>
                            <strong className="usage-stat__value">
                              {formatTokenCount(usage.requests)}
                            </strong>
                            <span className="usage-stat__hint">Completed answers</span>
                          </div>
                        </div>

                        <div className="well usage-well">
                          {usage.requests === 0 ? (
                            <div className="history-empty">
                              <Gauge size={22} strokeWidth={1.6} aria-hidden="true" />
                              <strong>No token usage yet</strong>
                              <span>Usage appears here after Wiri completes an answer.</span>
                            </div>
                          ) : (
                            <div className="usage-table-wrap">
                              <table className="usage-table">
                                <thead>
                                  <tr>
                                    <th scope="col">Provider</th>
                                    <th scope="col">Requests</th>
                                    <th scope="col">Input</th>
                                    <th scope="col">Output</th>
                                    <th scope="col">Total</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {usage.providers.map((row) => (
                                    <tr
                                      key={row.provider}
                                      className={row.requests === 0 ? "is-empty" : undefined}
                                    >
                                      <th scope="row">
                                        <span
                                          className={`usage-dot usage-dot--${row.provider}`}
                                          aria-hidden="true"
                                        />
                                        {usageProviderName(row.provider)}
                                      </th>
                                      <td>{formatTokenCount(row.requests)}</td>
                                      <td>{formatTokenCount(row.inputTokens)}</td>
                                      <td>{formatTokenCount(row.outputTokens)}</td>
                                      <td className="usage-table__total">
                                        {formatTokenCount(row.totalTokens)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>

                        {usageActionError && (
                          <p
                            className="inline-feedback inline-feedback--error usage-action-error"
                            role="alert"
                          >
                            <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
                            {usageActionError}
                          </p>
                        )}

                        <p className="field-hint usage-footnote">
                          Counts come from the usage metadata each provider returns. Some
                          OpenAI-compatible servers don't report tokens; those answers still count
                          toward Requests. Stored locally in usage.json.
                        </p>
                      </>
                    )}
                  </section>

                  {/* ------------------------------------------------------- Shortcuts & startup */}
                  <section id="shortcut" className="settings-section" aria-labelledby="shortcut-heading">
                    <div className="section-heading">
                      <h2 id="shortcut-heading">Shortcuts &amp; startup</h2>
                      <p>Change Wiri's shortcuts and choose how it starts.</p>
                    </div>

                    <div className="well">
                      {SHORTCUT_DEFINITIONS.map((shortcut) => {
                        const changed = form[shortcut.key] !== info.settings[shortcut.key];
                        const labelId = `shortcut-${shortcut.key}-label`;
                        return (
                          <div key={shortcut.key} className="well-row well-row--top shortcut-row">
                            <div className="well-row__text">
                              <span className="field-label" id={labelId}>
                                {shortcut.label}
                                {changed && <span className="pending-chip">Save to apply</span>}
                              </span>
                              <p className="field-hint">{shortcut.description}</p>
                              {shortcut.key === "hotkey" &&
                                info.hotkeyError &&
                                form.hotkey === info.settings.hotkey && (
                                  <div className="callout callout--warn" role="alert">
                                    <TriangleAlert size={16} strokeWidth={1.9} aria-hidden="true" />
                                    <div>
                                      <strong>Current shortcut isn't active</strong>
                                      <p>{info.hotkeyError}</p>
                                    </div>
                                  </div>
                                )}
                            </div>
                            <div className="well-row__control">
                              <HotkeyRecorder
                                value={form[shortcut.key]}
                                label={shortcut.label}
                                allowPunctuation={shortcut.allowPunctuation}
                                validate={(hotkey) => validateShortcut(shortcut.key, hotkey)}
                                onChange={(hotkey) => updateForm(shortcut.key, hotkey)}
                                onRecordingChange={(recording) =>
                                  handleRecordingChange(shortcut.key, recording)
                                }
                              />
                              {form[shortcut.key] !== shortcut.defaultValue && (
                                <button
                                  type="button"
                                  className="link-button hotkey-reset"
                                  onClick={() =>
                                    updateForm(shortcut.key, shortcut.defaultValue)
                                  }
                                >
                                  Reset to default ({formatHotkey(shortcut.defaultValue)})
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}

                      <div className="well-row shortcut-row">
                        <div className="well-row__text">
                          <span className="field-label" id="autostart-label">
                            Start with Windows
                          </span>
                          <p className="field-hint">
                            Launch Wiri quietly in the system tray when you sign in. Use the tray
                            menu to summon it.
                          </p>
                          {autostartNotice && (
                            <p className="inline-feedback inline-feedback--error" role="alert">
                              <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
                              {autostartNotice}
                            </p>
                          )}
                        </div>
                        <div className="well-row__control well-row__control--end">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={form.launchAtLogin}
                            aria-labelledby="autostart-label"
                            className={`switch${form.launchAtLogin ? " is-on" : ""}`}
                            onClick={() => {
                              setAutostartNotice(null);
                              updateForm("launchAtLogin", !form.launchAtLogin);
                            }}
                          >
                            <span className="switch__thumb" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </section>
                </div>
              </div>

              <footer className="savebar">
                {saveStatus}
                <div className="savebar__actions">
                  {dirty && (
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={handleDiscard}
                      disabled={saving}
                    >
                      Discard
                    </button>
                  )}
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => void handleSave()}
                    disabled={!dirty || saving}
                  >
                    {saving && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
                    {saving ? "Saving…" : "Save changes"}
                  </button>
                </div>
              </footer>
            </main>
          </div>
        )}
      </div>
    </div>
  );
}
