import { createElement, Fragment } from "react";
import { describe, expect, it } from "vitest";

import {
  codeBlockInfo,
  isAllowedExternalUrl,
  languageFromClassName,
  languageLabel,
  nodeToText,
  normalizeAnswer,
} from "./markdown";

describe("nodeToText", () => {
  it("flattens strings, numbers, arrays and elements", () => {
    expect(nodeToText("hello")).toBe("hello");
    expect(nodeToText(42)).toBe("42");
    expect(nodeToText(null)).toBe("");
    expect(nodeToText(false)).toBe("");
    expect(nodeToText(["a", 1, null, ["b"]])).toBe("a1b");
    expect(nodeToText(createElement("span", null, "in", createElement("b", null, "ner")))).toBe(
      "inner",
    );
    expect(
      nodeToText(createElement(Fragment, null, "one", " ", createElement("i", null, "two"))),
    ).toBe("one two");
  });
});

describe("codeBlockInfo", () => {
  it("extracts language and text from a react-markdown style <pre> child", () => {
    const child = createElement("code", { className: "language-ts" }, "const x = 1;\n");
    expect(codeBlockInfo(child)).toEqual({ code: "const x = 1;", language: "ts" });
  });

  it("keeps internal newlines but trims only the final newline", () => {
    const child = createElement(
      "code",
      { className: "hljs language-python" },
      "def hi():\n",
      "    return 'hi'\n",
      "\n",
    );
    expect(codeBlockInfo(child)).toEqual({
      code: "def hi():\n    return 'hi'\n",
      language: "python",
    });
  });

  it("handles plain text children and empty input", () => {
    expect(codeBlockInfo("plain code\n")).toEqual({ code: "plain code", language: "" });
    expect(codeBlockInfo(null)).toEqual({ code: "", language: "" });
  });
});

describe("language helpers", () => {
  it("parses language classes", () => {
    expect(languageFromClassName("language-ts")).toBe("ts");
    expect(languageFromClassName("hljs language-c++")).toBe("c++");
    expect(languageFromClassName("token")).toBe("");
    expect(languageFromClassName(undefined)).toBe("");
  });

  it("produces friendly language labels", () => {
    expect(languageLabel("ts")).toBe("TypeScript");
    expect(languageLabel("PY")).toBe("Python");
    expect(languageLabel("bash")).toBe("Bash");
    expect(languageLabel("")).toBe("Code");
    expect(languageLabel("zig")).toBe("Zig");
  });
});

describe("isAllowedExternalUrl", () => {
  it("allows only clean http(s) links", () => {
    expect(isAllowedExternalUrl("https://example.com/path?q=1#top")).toBe(true);
    expect(isAllowedExternalUrl("http://localhost:3000")).toBe(true);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedExternalUrl("mailto:hi@example.com")).toBe(false);
    expect(isAllowedExternalUrl("https://user:pass@example.com")).toBe(false);
    expect(isAllowedExternalUrl("not a url")).toBe(false);
    expect(isAllowedExternalUrl("")).toBe(false);
  });
});

describe("normalizeAnswer", () => {
  it("normalizes line endings and trims outer whitespace", () => {
    expect(normalizeAnswer("  line one\r\nline two\n")).toBe("line one\nline two");
  });
});
