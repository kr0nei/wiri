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
  CircleAlert,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Keyboard,
  LoaderCircle,
  Moon,
  Palette,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

import { bridge } from "../lib/bridge";
import { extractErrorMessage } from "../lib/errors";
import { keyPlaceholder, settingsEqual, withProvider } from "../lib/settings";
import {
  DEFAULT_HOTKEY,
  DEFAULT_SYSTEM_PROMPT,
  EVENT_AUTOSTART_CHANGED,
  MAX_SYSTEM_PROMPT_CHARS,
  PROVIDERS,
  providerMeta,
  type AutostartChanged,
  type Provider,
  type Settings,
  type SettingsInfo,
  type Theme,
  type Verbosity,
} from "../lib/types";
import { HotkeyRecorder } from "./HotkeyRecorder";
import { WiriMark } from "./WiriMark";

const SECTION_IDS = ["provider", "appearance", "answers", "shortcut"] as const;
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

const TITLEBAR_DRAG_IGNORE = "button, a, input, textarea, select, [role='switch']";

function ProviderGlyph({ provider }: { provider: Provider }) {
  if (provider === "openai") return <Sparkles size={17} strokeWidth={1.9} aria-hidden="true" />;
  if (provider === "anthropic") return <Asterisk size={19} strokeWidth={2} aria-hidden="true" />;
  return <Cable size={17} strokeWidth={1.9} aria-hidden="true" />;
}

function formatTemperature(value: number): string {
  return value.toFixed(2);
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

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollLockRef = useRef(0);
  const recordingRef = useRef(false);
  const savedTimerRef = useRef<number | null>(null);

  const handleRecordingChange = useCallback((recording: boolean) => {
    recordingRef.current = recording;
  }, []);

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

  // Escape hides the settings window, unless the shortcut recorder is capturing keys.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "Escape" || event.repeat) return;
      if (recordingRef.current) return;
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

  const handleScroll = () => {
    if (Date.now() < scrollLockRef.current) return;
    const container = scrollRef.current;
    if (!container) return;
    // Near the bottom the last section can never reach the top probe; select it explicitly.
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 8) {
      setActiveSection(SECTION_IDS[SECTION_IDS.length - 1]);
      return;
    }
    const containerTop = container.getBoundingClientRect().top;
    const probe = Math.min(200, container.clientHeight * 0.35);
    let current: SectionId = "provider";
    for (const id of SECTION_IDS) {
      const element = document.getElementById(id);
      if (!element) continue;
      const relativeTop = element.getBoundingClientRect().top - containerTop;
      if (relativeTop <= probe) current = id;
    }
    setActiveSection(current);
  };

  const meta = form ? providerMeta(form.provider) : PROVIDERS[0];
  const keyConfigured = Boolean(form && info?.keysConfigured[form.provider]);
  const selectedVerbosity =
    VERBOSITY_OPTIONS.find((option) => option.id === form?.verbosity) ?? VERBOSITY_OPTIONS[1];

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
                  className={`settings-nav__item${activeSection === "shortcut" ? " is-active" : ""}`}
                  onClick={() => scrollToSection("shortcut")}
                  aria-current={activeSection === "shortcut" ? "true" : undefined}
                >
                  <Keyboard size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span>Shortcut &amp; startup</span>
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
                  <span>Wiri v0.1.0</span>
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
                      <p>Choose which model answers your questions.</p>
                    </div>

                    <div className="well">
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

                  {/* ------------------------------------------------------- Shortcut & startup */}
                  <section id="shortcut" className="settings-section" aria-labelledby="shortcut-heading">
                    <div className="section-heading">
                      <h2 id="shortcut-heading">Shortcut &amp; startup</h2>
                      <p>Decide how Wiri appears when you need it.</p>
                    </div>

                    <div className="well">
                      <div className="well-row well-row--top">
                        <div className="well-row__text">
                          <span className="field-label" id="hotkey-label">
                            Global shortcut
                            {form.hotkey !== info.settings.hotkey && (
                              <span className="pending-chip">Save to apply</span>
                            )}
                          </span>
                          <p className="field-hint">
                            Summons Wiri from any app. Press it again or Esc to hide the palette.
                          </p>
                          {info.hotkeyError && form.hotkey === info.settings.hotkey && (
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
                            value={form.hotkey}
                            onChange={(hotkey) => updateForm("hotkey", hotkey)}
                            onRecordingChange={handleRecordingChange}
                          />
                          {form.hotkey !== DEFAULT_HOTKEY && (
                            <button
                              type="button"
                              className="link-button hotkey-reset"
                              onClick={() => updateForm("hotkey", DEFAULT_HOTKEY)}
                            >
                              Reset to default ({DEFAULT_HOTKEY.replace(/\+/g, " + ")})
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="well-row">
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
