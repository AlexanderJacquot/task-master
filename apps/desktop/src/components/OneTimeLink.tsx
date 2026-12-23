// A link made just now, whose secret is shown only this once: a field to select it, and Copy.

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, cx, INPUT } from "./ui";

export function OneTimeLink({ url, label, note }: { url: string; label: string; note: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another link was not copied yet
  useEffect(() => {
    setCopied(false);
    setFailed(false);
  }, [url]);
  const copy = () =>
    navigator.clipboard.writeText(url).then(
      () => setCopied(true),
      () => setFailed(true),
    );
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <div className="flex items-center gap-2">
        <input
          readOnly
          aria-label={label}
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          className={cx(INPUT, "min-w-0 flex-1 py-1 font-mono text-[12px]")}
        />
        <Button size="sm" onClick={() => void copy()}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="mt-2 text-[12px] text-ink-3">{note}</p>
      {failed && (
        <p role="alert" className="mt-1 text-[12px] text-danger">
          The link could not be copied: select it and copy it by hand.
        </p>
      )}
    </div>
  );
}
