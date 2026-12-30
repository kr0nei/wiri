import { describe, expect, it } from "vitest";

import { keyPlaceholder, settingsEqual, withProvider } from "./settings";
import { DEFAULT_SYSTEM_PROMPT, usageProviderName, type Settings } from "./types";

const base: Settings = {
  provider: "openai",
  model: "gpt-4.1-mini",
  baseUrl: "http://localhost:11434/v1",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  verbosity: "balanced",
  effort: "auto",
  backgroundAnswers: false,
  useOpencode: true,
  opencodeModel: "",
  temperature: 0.4,
  theme: "light",
  hotkey: "Ctrl+Shift+Space",
  copyShortcut: "Ctrl+C",
  editShortcut: "Ctrl+E",
  saveShortcut: "Ctrl+Enter",
  settingsShortcut: "Ctrl+,",
  newlineShortcut: "Shift+Enter",
  launchAtLogin: false,
};

describe("settingsEqual", () => {
  it("treats backend-normalized whitespace and trailing slashes as equal", () => {
    expect(
      settingsEqual(base, {
        ...base,
        model: "  gpt-4.1-mini ",
        baseUrl: " http://localhost:11434/v1/// ",
        systemPrompt: ` ${DEFAULT_SYSTEM_PROMPT}  `,
        opencodeModel: "  ",
      }),
    ).toBe(true);
  });

  it("detects each meaningful change", () => {
    const changes: Partial<Settings>[] = [
      { provider: "anthropic" },
      { model: "gpt-4.1" },
      { baseUrl: "https://example.com/v1" },
      { systemPrompt: "Be brief." },
      { verbosity: "concise" },
      { effort: "high" },
      { backgroundAnswers: true },
      { useOpencode: false },
      { opencodeModel: "openai/gpt-4.1-mini" },
      { temperature: 0.5 },
      { theme: "dark" },
      { hotkey: "Ctrl+Shift+K" },
      { copyShortcut: "Ctrl+Shift+C" },
      { editShortcut: "Ctrl+Shift+E" },
      { saveShortcut: "Ctrl+S" },
      { settingsShortcut: "Ctrl+O" },
      { newlineShortcut: "Alt+Enter" },
      { launchAtLogin: true },
    ];
    for (const change of changes) {
      expect(settingsEqual(base, { ...base, ...change })).toBe(false);
    }
  });
});

describe("withProvider", () => {
  it("resets model and base URL to the new provider's defaults", () => {
    const next = withProvider(
      { ...base, provider: "openai", model: "custom-model", baseUrl: "https://example.com/v1" },
      "anthropic",
    );
    expect(next.provider).toBe("anthropic");
    expect(next.model).toBe("claude-sonnet-4-5");
    expect(next.baseUrl).toBe("https://api.anthropic.com/v1");
    expect(next.hotkey).toBe(base.hotkey);
    expect(next.systemPrompt).toBe(base.systemPrompt);
  });

  it("returns the same object when the provider is unchanged", () => {
    expect(withProvider(base, "openai")).toBe(base);
  });

  it("switches to the compatible defaults", () => {
    const next = withProvider(base, "openai_compatible");
    expect(next.model).toBe("llama3.2");
    expect(next.baseUrl).toBe("http://localhost:11434/v1");
  });
});

describe("keyPlaceholder", () => {
  it("changes wording when a key is already saved", () => {
    expect(keyPlaceholder(true)).toMatch(/saved/i);
    expect(keyPlaceholder(false)).toMatch(/paste/i);
  });
});

describe("usageProviderName", () => {
  it("labels OpenCode and API providers", () => {
    expect(usageProviderName("opencode")).toBe("OpenCode");
    expect(usageProviderName("openai")).toBe("OpenAI");
    expect(usageProviderName("openai_compatible")).toBe("OpenAI-compatible");
  });
});
