import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { ArrowUp, CircleAlert, LoaderCircle, Settings2 } from "lucide-react";

import { bridge } from "../lib/bridge";
import { extractErrorMessage } from "../lib/errors";
import { MAX_PROMPT_CHARS } from "../lib/types";
import { WiriMark } from "./WiriMark";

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

/**
 * Wiri's command palette. Pressing Enter hands the question to the Rust backend, closes the
 * palette immediately, and lets the backend post a desktop notification when the answer arrives.
 * Full answers live in Settings → History; the palette always opens fresh.
 */
export function PaletteView() {
  const [query, setQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Keep the native window sized to the measured HUD (including the shadow margins and error row).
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

  // Focus and size the ask field on every summon.
  useEffect(() => {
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
  }, []);

  const openSettings = useCallback(() => {
    void bridge.invoke("open_settings").catch(() => {});
  }, []);

  const hidePalette = useCallback(() => {
    void bridge.invoke("hide_window").catch(() => {});
  }, []);

  const submit = useCallback(
    async (override?: string) => {
      if (submitting) return;
      const question = (override ?? query).trim();
      if (!question) return;

      if (question.length > MAX_PROMPT_CHARS) {
        setError(
          `That question is too long (maximum ${MAX_PROMPT_CHARS.toLocaleString()} characters). Try shortening it.`,
        );
        return;
      }

      setSubmitting(true);
      setError(null);
      try {
        // The backend spawns the request, saves history/usage, and notifies when it finishes.
        await bridge.invoke("ask_in_background", {
          requestId: newRequestId(),
          prompt: question,
        });
        setQuery("");
        try {
          await bridge.invoke("hide_window");
        } catch (hideError) {
          setSubmitting(false);
          setError(
            extractErrorMessage(
              hideError,
              "The answer is on its way, but Wiri couldn't close the input box.",
            ),
          );
        }
      } catch (invokeError) {
        setSubmitting(false);
        setError(
          extractErrorMessage(invokeError, "Wiri couldn't start that request. Try again."),
        );
      }
    },
    [query, submitting],
  );

  // Esc dismisses the palette; Ctrl+, opens Settings. Both leave background answers running.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === "Escape") {
        if (event.repeat) return;
        event.preventDefault();
        hidePalette();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === ",") {
        event.preventDefault();
        openSettings();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hidePalette, openSettings]);

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) hidePalette();
  };

  const startDrag = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, textarea, .hud-key")) return;
    void bridge.invoke("start_dragging").catch(() => {});
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <div
      className="palette-stage palette-stage--idle"
      ref={stageRef}
      onMouseDown={handleBackdropMouseDown}
    >
      <div className="hud hud--idle" onMouseDown={startDrag}>
        <div className="hud__mark" aria-hidden="true">
          <WiriMark size={22} dotColor="var(--hud-dot)" />
        </div>
        <textarea
          ref={inputRef}
          className="hud__input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (error) setError(null);
            autosizeInput(event.currentTarget);
          }}
          onKeyDown={handleInputKeyDown}
          rows={1}
          placeholder="Ask Wiri anything…"
          aria-label="Ask Wiri anything"
          maxLength={MAX_PROMPT_CHARS}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="sentences"
          spellCheck={false}
          readOnly={submitting}
        />
        <div className="hud__controls">
          <button
            type="button"
            className="hud-icon-button"
            onClick={openSettings}
            title="Settings (Ctrl+,)"
            aria-label="Open settings"
            disabled={submitting}
          >
            <Settings2 size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
          <kbd className="hud-key" title="Press Esc to dismiss">
            esc
          </kbd>
          <button
            type="button"
            className="hud__send"
            aria-label={submitting ? "Sending" : "Ask Wiri"}
            title="Ask (Enter)"
            disabled={!query.trim() || submitting}
            onClick={() => void submit()}
          >
            {submitting ? (
              <LoaderCircle size={18} className="spin" aria-hidden="true" />
            ) : (
              <ArrowUp size={19} strokeWidth={2.4} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="hud-error" role="alert">
          <CircleAlert size={14} strokeWidth={2.1} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <span className="sr-only" role="status" aria-live="polite">
        {submitting ? "Sent. Wiri will notify you when the answer is ready." : ""}
      </span>
    </div>
  );
}
