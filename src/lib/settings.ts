import { providerMeta, type Provider, type Settings } from "./types";

function normalizedBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

/** Compares the fields that `save_settings` validates/normalizes so "dirty" matches the backend. */
export function settingsEqual(a: Settings, b: Settings): boolean {
  return (
    a.provider === b.provider &&
    a.model.trim() === b.model.trim() &&
    normalizedBaseUrl(a.baseUrl) === normalizedBaseUrl(b.baseUrl) &&
    a.systemPrompt.trim() === b.systemPrompt.trim() &&
    a.verbosity === b.verbosity &&
    a.effort === b.effort &&
    a.backgroundAnswers === b.backgroundAnswers &&
    a.useOpencode === b.useOpencode &&
    a.opencodeModel.trim() === b.opencodeModel.trim() &&
    Math.abs(a.temperature - b.temperature) < 1e-6 &&
    a.theme === b.theme &&
    a.hotkey === b.hotkey &&
    a.copyShortcut === b.copyShortcut &&
    a.editShortcut === b.editShortcut &&
    a.saveShortcut === b.saveShortcut &&
    a.settingsShortcut === b.settingsShortcut &&
    a.newlineShortcut === b.newlineShortcut &&
    a.launchAtLogin === b.launchAtLogin
  );
}

/**
 * Switching provider resets the model and base URL to that provider's defaults so a model name
 * from one API is never accidentally sent to another.
 */
export function withProvider(form: Settings, provider: Provider): Settings {
  if (form.provider === provider) return form;
  const meta = providerMeta(provider);
  return {
    ...form,
    provider,
    model: meta.defaultModel,
    baseUrl: meta.defaultBaseUrl,
  };
}

export function keyPlaceholder(configured: boolean): string {
  return configured ? "Saved — enter a new key to replace it" : "Paste your API key";
}
