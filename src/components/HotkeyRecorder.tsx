import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { captureHotkey, formatHotkey, hotkeyTokens } from "../lib/hotkey";


interface HotkeyRecorderProps {
  value: string;
  onChange: (hotkey: string) => void;
  disabled?: boolean;
  onRecordingChange?: (recording: boolean) => void;
  /** Name used in screen-reader descriptions. */
  label?: string;
  /** Let in-app shortcuts use punctuation keys such as Ctrl+, */
  allowPunctuation?: boolean;
  /** Returns a user-facing error when a recorded combination should be rejected. */
  validate?: (hotkey: string) => string | null;
}

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS", "AltGraph", "Super"]);

function modifierPreview(event: KeyboardEvent<HTMLButtonElement>): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Win");
  parts.push("…");
  return parts.join(" + ");
}

/** Accessible shortcut field: click, hold modifiers, press a key. Esc cancels recording. */
export function HotkeyRecorder({
  value,
  onChange,
  disabled = false,
  onRecordingChange,
  label = "shortcut",
  allowPunctuation = false,
  validate,
}: HotkeyRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const setRecordingState = useCallback(
    (next: boolean) => {
      setRecording(next);
      onRecordingChange?.(next);
      if (!next) {
        setPreview(null);
      }
    },
    [onRecordingChange],
  );

  const cancelRecording = useCallback(() => {
    setRecordingState(false);
    setHint(null);
  }, [setRecordingState]);

  useEffect(() => {
    return () => onRecordingChange?.(false);
  }, [onRecordingChange]);

  useEffect(() => {
    if (disabled && recording) cancelRecording();
  }, [disabled, recording, cancelRecording]);

  const startRecording = () => {
    if (disabled) return;
    setHint(null);
    setPreview(null);
    setRecordingState(true);
    buttonRef.current?.focus({ preventScroll: true });
  };

  const handleClick = () => {
    if (recording) cancelRecording();
    else startRecording();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRecording();
      return;
    }

    // Plain Tab leaves the field and moves focus onward; with a modifier it can be recorded.
    if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
      cancelRecording();
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (MODIFIER_KEYS.has(event.key) || event.code.startsWith("Control") || event.code.startsWith("Shift") || event.code.startsWith("Alt") || event.code.startsWith("Meta")) {
      if (!event.repeat) setPreview(modifierPreview(event));
      setHint(null);
      return;
    }

    const result = captureHotkey(
      {
        code: event.code,
        key: event.key,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
      },
      { allowPunctuation },
    );

    if (result.ok) {
      const validationError = validate?.(result.hotkey) ?? null;
      if (validationError) {
        setHint(validationError);
        setPreview(null);
        return;
      }
      onChange(result.hotkey);
      setRecordingState(false);
      setHint(null);
      return;
    }

    if (result.reason === "no-modifier") {
      setHint("Add Ctrl, Alt, Shift, or Win — then press a key.");
      setPreview(null);
    } else if (result.reason === "unsupported") {
      setHint("That key can't be used. Try a letter, number, F-key, Space, or arrow.");
    }
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    // If all modifiers were released without a main key, fall back to the waiting placeholder.
    if (MODIFIER_KEYS.has(event.key) && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
      setPreview(null);
    }
  };

  const handleBlur = () => {
    if (recording) cancelRecording();
  };

  const tokens = hotkeyTokens(value);

  return (
    <div className="hotkey-recorder">
      <button
        ref={buttonRef}
        type="button"
        className={`hotkey-field${recording ? " is-recording" : ""}`}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onBlur={handleBlur}
        disabled={disabled}
        aria-pressed={recording}
        aria-label={
          recording
            ? `Recording ${label}. Press modifiers and a key, or Escape to cancel.`
            : `Current ${label} ${formatHotkey(value)}. Activate to record a new shortcut.`
        }
      >
        {recording ? (
          <span className="hotkey-recording" aria-hidden="true">
            <span className="recording-dot" />
            <span>{preview ?? "Press shortcut…"}</span>
          </span>
        ) : (
          <span className="hotkey-tokens" aria-hidden="true">
            {tokens.map((token, index) => (
              <Fragment key={`${token}-${index}`}>
                {index > 0 && <span className="hotkey-plus">+</span>}
                <kbd>{token}</kbd>
              </Fragment>
            ))}
          </span>
        )}
        <span className="hotkey-field__action">{recording ? "Cancel (Esc)" : "Change"}</span>
      </button>
      {recording && !hint && (
        <p className="field-hint field-hint--recording" role="status">
          Hold at least one modifier and press a key. Esc cancels.
        </p>
      )}
      {hint && (
        <p className="field-hint field-hint--warn" role="status">
          {hint}
        </p>
      )}
    </div>
  );
}
