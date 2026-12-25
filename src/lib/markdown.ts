import { Children, isValidElement, type ReactNode } from "react";

/** Flattens a React node tree (as produced by react-markdown) into plain text. */
export function nodeToText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((child) => nodeToText(child)).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeToText(node.props.children);
  }
  return "";
}

export function languageFromClassName(className: string | undefined): string {
  if (!className) return "";
  const match = /(?:^|\s)language-([\w+#.-]+)/.exec(className);
  return match ? match[1] : "";
}

/**
 * Extracts the code and language from the children of a Markdown `<pre>` element.
 * react-markdown renders `<pre><code className="language-ts">…</code></pre>`.
 */
export function codeBlockInfo(children: ReactNode): { code: string; language: string } {
  const list = Children.toArray(children);
  const codeElement =
    list.find(
      (child) =>
        isValidElement<{ className?: string }>(child) &&
        typeof child.type === "string" &&
        child.type === "code",
    ) ?? list[0];

  if (isValidElement<{ className?: string; children?: ReactNode }>(codeElement)) {
    const language = languageFromClassName(codeElement.props.className);
    return {
      code: nodeToText(codeElement.props.children).replace(/\n$/, ""),
      language,
    };
  }
  return { code: nodeToText(children).replace(/\n$/, ""), language: "" };
}

const LANGUAGE_LABELS: Record<string, string> = {
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  py: "Python",
  python: "Python",
  sh: "Shell",
  bash: "Bash",
  shell: "Shell",
  zsh: "Shell",
  json: "JSON",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  rs: "Rust",
  rust: "Rust",
  sql: "SQL",
  md: "Markdown",
  markdown: "Markdown",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  cs: "C#",
  go: "Go",
  java: "Java",
  kotlin: "Kotlin",
  swift: "Swift",
  ruby: "Ruby",
  php: "PHP",
  text: "Plain text",
  txt: "Plain text",
  plaintext: "Plain text",
};

/** Friendly label for a fenced code block header. Unknown languages are capitalized. */
export function languageLabel(language: string): string {
  const trimmed = language.trim();
  if (!trimmed) return "Code";
  const known = LANGUAGE_LABELS[trimmed.toLowerCase()];
  if (known) return known;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/** Client-side mirror of the Rust URL check (the backend remains authoritative). */
export function isAllowedExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname.length > 0 &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/** Joins markdown text cleanly, used when normalizing edited answers for comparison. */
export function normalizeAnswer(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}
