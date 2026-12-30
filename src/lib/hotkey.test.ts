import { describe, expect, it } from "vitest";

import {
  captureHotkey,
  formatHotkey,
  hotkeyTokens,
  isCopyShortcut,
  keyFromCode,
  shortcutMatches,
  shortcutSignature,
} from "./hotkey";

function keyEvent(code: string, key: string, modifiers: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) {
  return {
    code,
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...modifiers,
  };
}

describe("keyFromCode", () => {
  it("maps letters, digits, function keys and navigation keys", () => {
    expect(keyFromCode("KeyK")).toBe("K");
    expect(keyFromCode("Digit7")).toBe("7");
    expect(keyFromCode("F1")).toBe("F1");
    expect(keyFromCode("F12")).toBe("F12");
    expect(keyFromCode("F24")).toBe("F24");
    expect(keyFromCode("Space")).toBe("Space");
    expect(keyFromCode("Enter")).toBe("Enter");
    expect(keyFromCode("ArrowUp")).toBe("Up");
    expect(keyFromCode("PageDown")).toBe("PageDown");
  });

  it("rejects unsupported keys", () => {
    expect(keyFromCode("F25")).toBeNull();
    expect(keyFromCode("F0")).toBeNull();
    expect(keyFromCode("Semicolon")).toBeNull();
    expect(keyFromCode("NumpadEnter")).toBeNull();
    expect(keyFromCode("KeyAB")).toBeNull();
  });

  it("maps punctuation only when allowed", () => {
    expect(keyFromCode("Comma", true)).toBe(",");
    expect(keyFromCode("Slash", true)).toBe("/");
    expect(keyFromCode("Comma")).toBeNull();
  });
});

describe("captureHotkey", () => {
  it("captures the default shortcut", () => {
    expect(captureHotkey(keyEvent("Space", " ", { ctrlKey: true, shiftKey: true }))).toEqual({
      ok: true,
      hotkey: "Ctrl+Shift+Space",
    });
  });

  it("orders modifiers canonically as Ctrl, Alt, Shift, Super", () => {
    expect(
      captureHotkey(
        keyEvent("KeyK", "k", { metaKey: true, shiftKey: true, ctrlKey: true, altKey: true }),
      ),
    ).toEqual({ ok: true, hotkey: "Ctrl+Alt+Shift+Super+K" });
  });

  it("waits for a non-modifier key while modifiers are held", () => {
    expect(captureHotkey(keyEvent("ControlLeft", "Control", { ctrlKey: true }))).toEqual({
      ok: false,
      reason: "modifiers",
    });
    expect(captureHotkey(keyEvent("ShiftLeft", "Shift", { shiftKey: true }))).toEqual({
      ok: false,
      reason: "modifiers",
    });
  });

  it("requires at least one modifier", () => {
    expect(captureHotkey(keyEvent("KeyA", "a"))).toEqual({ ok: false, reason: "no-modifier" });
    expect(captureHotkey(keyEvent("Space", " "))).toEqual({ ok: false, reason: "no-modifier" });
  });

  it("reports unsupported keys without modifiers too", () => {
    expect(captureHotkey(keyEvent("Semicolon", ";", { ctrlKey: true }))).toEqual({
      ok: false,
      reason: "unsupported",
    });
  });

  it("captures digits, function keys and arrows", () => {
    expect(captureHotkey(keyEvent("Digit1", "1", { altKey: true }))).toEqual({
      ok: true,
      hotkey: "Alt+1",
    });
    expect(captureHotkey(keyEvent("F11", "F11", { ctrlKey: true, shiftKey: true }))).toEqual({
      ok: true,
      hotkey: "Ctrl+Shift+F11",
    });
    expect(captureHotkey(keyEvent("ArrowUp", "ArrowUp", { ctrlKey: true }))).toEqual({
      ok: true,
      hotkey: "Ctrl+Up",
    });
  });

  it("captures punctuation for in-app shortcuts when enabled", () => {
    expect(captureHotkey(keyEvent("Comma", ",", { ctrlKey: true }), { allowPunctuation: true })).toEqual({
      ok: true,
      hotkey: "Ctrl+,",
    });
    expect(captureHotkey(keyEvent("Comma", ",", { ctrlKey: true }))).toEqual({
      ok: false,
      reason: "unsupported",
    });
  });
});

describe("display helpers", () => {
  it("renders keycaps with friendly names", () => {
    expect(hotkeyTokens("Ctrl+Shift+Space")).toEqual(["Ctrl", "Shift", "Space"]);
    expect(hotkeyTokens("Super+Alt+ArrowLeft")).toEqual(["Win", "Alt", "←"]);
    expect(hotkeyTokens("Ctrl+F2")).toEqual(["Ctrl", "F2"]);
    expect(formatHotkey("Ctrl+Shift+Space")).toBe("Ctrl + Shift + Space");
    expect(formatHotkey("Ctrl+Up")).toBe("Ctrl + ↑");
  });
});

describe("shortcutMatches", () => {
  it("matches modifier combinations and rejects extra modifiers", () => {
    expect(shortcutMatches(keyEvent("KeyC", "c", { ctrlKey: true }), "Ctrl+C")).toBe(true);
    expect(shortcutMatches(keyEvent("KeyC", "c", { metaKey: true }), "Ctrl+C")).toBe(true);
    expect(shortcutMatches(keyEvent("KeyC", "c", { ctrlKey: true, shiftKey: true }), "Ctrl+C")).toBe(false);
    expect(shortcutMatches(keyEvent("KeyC", "c", { ctrlKey: true, altKey: true }), "Ctrl+C")).toBe(false);
    expect(shortcutMatches(keyEvent("KeyE", "e", { ctrlKey: true }), "Ctrl+E")).toBe(true);
    expect(shortcutMatches(keyEvent("Enter", "Enter", { shiftKey: true }), "Shift+Enter")).toBe(true);
    expect(shortcutMatches(keyEvent("Enter", "Enter"), "Shift+Enter")).toBe(false);
  });

  it("matches punctuation keys and normalizes signatures", () => {
    expect(shortcutMatches(keyEvent("Comma", ",", { ctrlKey: true }), "Ctrl+,")).toBe(true);
    expect(shortcutMatches(keyEvent("Slash", "/", { ctrlKey: true }), "Ctrl+/")).toBe(true);
    expect(shortcutSignature("Ctrl+Shift+C")).toBe("ctrl+shift+c");
  });
});

describe("isCopyShortcut", () => {
  it("detects Ctrl/Cmd+C and ignores Alt or plain C", () => {
    expect(isCopyShortcut({ key: "c", ctrlKey: true, metaKey: false, altKey: false })).toBe(true);
    expect(isCopyShortcut({ key: "C", code: "KeyC", metaKey: true, ctrlKey: false, altKey: false })).toBe(true);
    expect(isCopyShortcut({ key: "c", ctrlKey: true, metaKey: false, altKey: true })).toBe(false);
    expect(isCopyShortcut({ key: "c", ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
    expect(isCopyShortcut({ key: "v", ctrlKey: true, metaKey: false, altKey: false })).toBe(false);
  });
});
