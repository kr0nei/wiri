export interface KeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type CaptureResult =
  | { ok: true; hotkey: string }
  | { ok: false; reason: "modifiers" | "no-modifier" | "unsupported" };

const MODIFIER_KEYS = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "AltGraph",
  "OS",
  "Super",
]);

const NAMED_CODES: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

/** Maps a physical key (`KeyboardEvent.code`) to the canonical key name Wiri stores. */
export function keyFromCode(code: string): string | null {
  if (code in NAMED_CODES) return NAMED_CODES[code];

  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];

  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];

  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (fn) return `F${Number(fn[1])}`;

  return null;
}

/** Turns a keyboard event into the canonical accelerator string Wiri's Rust side expects. */
export function captureHotkey(event: KeyEventLike): CaptureResult {
  if (MODIFIER_KEYS.has(event.key) || MODIFIER_KEYS.has(event.code)) {
    return { ok: false, reason: "modifiers" };
  }

  const key = keyFromCode(event.code);
  if (!key) return { ok: false, reason: "unsupported" };

  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Super");

  if (parts.length === 0) return { ok: false, reason: "no-modifier" };

  parts.push(key);
  return { ok: true, hotkey: parts.join("+") };
}

/** Splits a stored accelerator into display-friendly keycap labels. */
export function hotkeyTokens(hotkey: string): string[] {
  return hotkey
    .split("+")
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((token) => {
      switch (token.toLowerCase()) {
        case "ctrl":
        case "control":
          return "Ctrl";
        case "alt":
        case "option":
          return "Alt";
        case "shift":
          return "Shift";
        case "super":
        case "win":
        case "meta":
        case "cmd":
        case "command":
          return "Win";
        case "up":
        case "arrowup":
          return "↑";
        case "down":
        case "arrowdown":
          return "↓";
        case "left":
        case "arrowleft":
          return "←";
        case "right":
        case "arrowright":
          return "→";
        case "space":
          return "Space";
        case "enter":
          return "Enter";
        case "pageup":
          return "PgUp";
        case "pagedown":
          return "PgDn";
        default:
          return token.length === 1 ? token.toUpperCase() : token;
      }
    });
}

export function formatHotkey(hotkey: string): string {
  return hotkeyTokens(hotkey).join(" + ");
}

/** True for Ctrl+C / Cmd+C without Alt, regardless of letter case or active layout. */
export function isCopyShortcut(event: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  return event.key.toLowerCase() === "c" || event.code === "KeyC";
}
