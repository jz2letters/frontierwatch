import { useState } from "react";

type CopyStatus = "idle" | "copied";

const COPIED_RESET_MS = 2000;

export function CopyBlock({ text }: { text: string }) {
  const [status, setStatus] = useState<CopyStatus>("idle");

  async function onCopy() {
    await navigator.clipboard.writeText(text);
    setStatus("copied");
    window.setTimeout(() => setStatus("idle"), COPIED_RESET_MS);
  }

  return (
    <div className="copy-block">
      <pre>
        <code>{text}</code>
      </pre>
      <button type="button" className="copy-button" onClick={onCopy}>
        <span aria-live="polite">{status === "copied" ? "[copied]" : "[copy]"}</span>
      </button>
    </div>
  );
}
