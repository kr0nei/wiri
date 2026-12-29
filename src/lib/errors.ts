import type { AskError } from "./types";

const FALLBACK_MESSAGE =
  "Something went wrong while asking Wiri. Check your connection and try again.";

const SETTINGS_CODES = new Set([
  "missing_key",
  "keyring",
  "auth",
  "config",
  "invalid_response",
]);

/** Converts whatever a rejected Tauri command throws into a structured AskError. */
export function normalizeAskError(error: unknown): AskError {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) {
      return {
        code: typeof record.code === "string" && record.code ? record.code : "unknown",
        message: record.message,
        retryable: record.retryable === true,
      };
    }
    if (typeof record.error === "string" && record.error.trim()) {
      return { code: "unknown", message: record.error, retryable: true };
    }
  }

  if (typeof error === "string") {
    const trimmed = error.trim();
    if (trimmed.startsWith("{")) {
      try {
        return normalizeAskError(JSON.parse(trimmed));
      } catch {
        // Fall through to treating it as a plain error message.
      }
    }
    if (trimmed) {
      return { code: "unknown", message: trimmed, retryable: true };
    }
  }

  return { code: "unknown", message: FALLBACK_MESSAGE, retryable: true };
}

/** Human-readable text for errors thrown by ordinary (non-ask) commands. */
export function extractErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) return record.message;
    if (typeof record.error === "string" && record.error.trim()) return record.error;
  }
  return fallback;
}

export function errorTitle(code: string): string {
  switch (code) {
    case "missing_key":
      return "Let's connect a model first";
    case "keyring":
      return "Couldn't reach your saved key";
    case "auth":
      return "That API key didn't work";
    case "rate_limit":
      return "A little too fast";
    case "timeout":
      return "That took too long";
    case "network":
      return "Lost the connection";
    case "config":
      return "Check your endpoint";
    case "invalid_request":
      return "Couldn't send that";
    case "invalid_response":
      return "Unexpected reply";
    case "provider":
      return "The model couldn't answer";
    case "opencode":
      return "OpenCode couldn't answer";
    default:
      return "Something went wrong";
  }
}

export function errorOffersSettings(error: AskError): boolean {
  if (SETTINGS_CODES.has(error.code)) return true;
  // Non-retryable provider/OpenCode errors (bad model, auth, billing) usually need a settings change.
  return (error.code === "provider" || error.code === "opencode") && !error.retryable;
}

export function errorOffersRetry(error: AskError): boolean {
  return error.retryable && error.code !== "invalid_request";
}
