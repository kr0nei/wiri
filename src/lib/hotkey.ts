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

const PUNCTUATION_CODES: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** Maps a physical key (`KeyboardEvent.code`) to the canonical key name Wiri stores. */
export function keyFromCode(code: string, allowPunctuation = false): string | null {
  if (code in NAMED_CODES) return NAMED_CODES[code];
  if (allowPunctuation && code in PUNCTUATION_CODES) return PUNCTUATION_CODES[code];

  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];

  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];

  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (fn) return `F${Number(fn[1])}`;

  return null;
}

/** Turns a keyboard event into the canonical accelerator string Wiri's Rust side expects. */
export function captureHotkey(
  event: KeyEventLike,
  options: { allowPunctuation?: boolean } = {},
): CaptureResult {
  if (MODIFIER_KEYS.has(event.key) || MODIFIER_KEYS.has(event.code)) {
    return { ok: false, reason: "modifiers" };
  }

  const key = keyFromCode(event.code, options.allowPunctuation === true);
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

/** Normalized comparison key for conflict detection and persisted shortcut values. */
export function shortcutSignature(hotkey: string): string {
  return hotkeyTokens(hotkey).join("+").toLowerCase();
}

function normalizeKeyName(key: string): string {
  const lowered = key.trim().toLowerCase();
  switch (lowered) {
    case "control":
      return "ctrl";
    case "option":
      return "alt";
    case "win":
    case "meta":
    case "cmd":
    case "command":
      return "super";
    case "arrowup":
      return "up";
    case "arrowdown":
      return "down";
    case "arrowleft":
      return "left";
    case "arrowright":
      return "right";
    default:
      return lowered;
  }
}

/** True when a keyboard event matches an accelerator stored by Wiri. */
export function shortcutMatches(event: KeyEventLike, accelerator: string): boolean {
  const tokens = accelerator
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let superKey = false;
  let keyToken: string | null = null;
  for (const token of tokens) {
    switch (token.toLowerCase()) {
      case "ctrl":
      case "control":
        ctrl = true;
        break;
      case "alt":
      case "option":
        alt = true;
        break;
      case "shift":
        shift = true;
        break;
      case "super":
      case "win":
      case "meta":
      case "cmd":
      case "command":
        superKey = true;
        break;
      default:
        keyToken = token;
    }
  }
  if (!keyToken) return false;

  const modifiersMatch = superKey
    ? event.metaKey && (ctrl ? event.ctrlKey : !event.ctrlKey)
    : ctrl
      ? event.ctrlKey || event.metaKey
      : !event.ctrlKey && !event.metaKey;
  if (!modifiersMatch || event.altKey !== alt || event.shiftKey !== shift) {
    return false;
  }

  const expectedKey = normalizeKeyName(keyToken);
  const fromCode = keyFromCode(event.code, true);
  if (fromCode && normalizeKeyName(fromCode) === expectedKey) return true;
  return normalizeKeyName(event.key) === expectedKey;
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
