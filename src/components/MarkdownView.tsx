import { useEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, ExternalLink } from "lucide-react";

import { bridge, copyTextToClipboard } from "../lib/bridge";
import { codeBlockInfo, isAllowedExternalUrl, languageLabel } from "../lib/markdown";

interface MarkdownViewProps {
  markdown: string;
  className?: string;
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    setStatus("idle");
  }, [code]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(code);
    setStatus(ok ? "copied" : "failed");
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setStatus("idle"), 1700);
  };

  return (
    <div className="code-block">
      <div className="code-block__head">
        <span className="code-block__lang">{languageLabel(language)}</span>
        <button
          type="button"
          className={`code-block__copy${status === "copied" ? " is-success" : ""}`}
          onClick={() => void handleCopy()}
          aria-label={status === "copied" ? "Code copied" : "Copy code"}
        >
          {status === "copied" ? <Check size={13} strokeWidth={2.6} /> : <Copy size={13} strokeWidth={2.1} />}
          <span>{status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : "Copy"}</span>
        </button>
      </div>
      <pre className="code-block__pre" tabIndex={0}>
        <code className={language ? `language-${language}` : undefined}>{code}</code>
      </pre>
    </div>
  );
}

const components: Components = {
  a({ href, children, ...props }) {
    if (!href || !isAllowedExternalUrl(href)) {
      return <span className="md-link md-link--disabled">{children}</span>;
    }
    return (
      <a
        {...props}
        href={href}
        className="md-link"
        rel="noreferrer noopener"
        target="_blank"
        title="Open in your browser"
        onClick={(event) => {
          event.preventDefault();
          void bridge
            .invoke("open_external", { url: href })
            .catch((error) => console.warn("Wiri couldn't open the link", error));
        }}
      >
        {children}
        <ExternalLink size={12} strokeWidth={2.2} aria-hidden="true" className="md-link__icon" />
      </a>
    );
  },
  pre({ children }) {
    const { code, language } = codeBlockInfo(children);
    return <CodeBlock code={code} language={language} />;
  },
  code({ className, children, ...props }) {
    const isBlock = Boolean(className?.includes("language-")) || String(children).includes("\n");
    if (isBlock) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code className="md-inline-code" {...props}>
        {children}
      </code>
    );
  },
  table({ children }) {
    return (
      <div className="md-table-wrap">
        <table>{children}</table>
      </div>
    );
  },
  img({ alt }) {
    // Wiri never loads remote images automatically. Keep the answer readable without
    // letting markdown trigger network requests from the WebView.
    return alt ? <span className="md-image-placeholder">[Image: {alt}]</span> : null;
  },
};

export function MarkdownView({ markdown, className }: MarkdownViewProps) {
  return (
    <div className={`markdown-body${className ? ` ${className}` : ""}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
