import { describe, expect, it } from "vitest";

import {
  errorOffersRetry,
  errorOffersSettings,
  errorTitle,
  extractErrorMessage,
  normalizeAskError,
} from "./errors";

describe("normalizeAskError", () => {
  it("keeps structured errors", () => {
    expect(
      normalizeAskError({ code: "rate_limit", message: "Slow down", retryable: true }),
    ).toEqual({ code: "rate_limit", message: "Slow down", retryable: true });
  });

  it("parses JSON-encoded errors returned as strings", () => {
    expect(
      normalizeAskError(
        JSON.stringify({ code: "missing_key", message: "Add a key", retryable: false }),
      ),
    ).toEqual({ code: "missing_key", message: "Add a key", retryable: false });
  });

  it("treats plain strings as retryable unknown errors", () => {
    expect(normalizeAskError("  network down  ")).toEqual({
      code: "unknown",
      message: "network down",
      retryable: true,
    });
  });

  it("falls back to a human-readable message for unknown shapes", () => {
    const result = normalizeAskError({ weird: true });
    expect(result.code).toBe("unknown");
    expect(result.retryable).toBe(true);
    expect(result.message).toMatch(/something went wrong/i);
    expect(normalizeAskError(null).message).toBe(result.message);
  });
});

describe("error presentation helpers", () => {
  it("gives every known code a specific title", () => {
    expect(errorTitle("missing_key")).toBe("Let's connect a model first");
    expect(errorTitle("rate_limit")).toBe("A little too fast");
    expect(errorTitle("auth")).toBe("That API key didn't work");
    expect(errorTitle("timeout")).toBe("That took too long");
    expect(errorTitle("network")).toBe("Lost the connection");
    expect(errorTitle("opencode")).toBe("OpenCode couldn't answer");
    expect(errorTitle("something-new")).toBe("Something went wrong");
  });

  it("offers settings for configuration-style errors", () => {
    for (const code of ["missing_key", "keyring", "auth", "config", "invalid_response"]) {
      expect(errorOffersSettings({ code, message: "x", retryable: false })).toBe(true);
    }
    expect(errorOffersSettings({ code: "provider", message: "x", retryable: false })).toBe(true);
    expect(errorOffersSettings({ code: "provider", message: "x", retryable: true })).toBe(false);
    expect(errorOffersSettings({ code: "opencode", message: "x", retryable: false })).toBe(true);
    expect(errorOffersSettings({ code: "opencode", message: "x", retryable: true })).toBe(false);
    expect(errorOffersSettings({ code: "rate_limit", message: "x", retryable: true })).toBe(false);
  });

  it("offers retry only when retryable and not an invalid prompt", () => {
    expect(errorOffersRetry({ code: "network", message: "x", retryable: true })).toBe(true);
    expect(errorOffersRetry({ code: "rate_limit", message: "x", retryable: true })).toBe(true);
    expect(errorOffersRetry({ code: "auth", message: "x", retryable: false })).toBe(false);
    expect(errorOffersRetry({ code: "invalid_request", message: "x", retryable: true })).toBe(false);
  });

  it("extracts text from command rejections", () => {
    expect(extractErrorMessage("Bad key", "fallback")).toBe("Bad key");
    expect(extractErrorMessage({ message: "Disk full" }, "fallback")).toBe("Disk full");
    expect(extractErrorMessage({ error: "Nope" }, "fallback")).toBe("Nope");
    expect(extractErrorMessage("", "fallback")).toBe("fallback");
    expect(extractErrorMessage(null, "fallback")).toBe("fallback");
  });
});
