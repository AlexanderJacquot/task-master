// A button for something that cannot be taken back: it asks once more, in its place.

import { useState } from "react";
import { Button } from "./ui";

export function AskButton({
  label,
  confirm,
  keep = "Keep",
  about,
  onConfirm,
}: {
  /** What the button says first; "…" is added. */
  label: string;
  confirm?: string;
  keep?: string;
  /** What it acts on, for screen readers: "Revoke the laptop". */
  about?: string;
  onConfirm(): Promise<unknown>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const named = about && { "aria-label": `${label} ${about}` };
  if (!asking) {
    return (
      <Button size="sm" variant="ghost" {...named} onClick={() => setAsking(true)}>
        {label}…
      </Button>
    );
  }
  return (
    <>
      <Button
        size="sm"
        className="border-danger text-danger"
        busy={busy}
        onClick={() => {
          setBusy(true);
          void onConfirm().finally(() => {
            setBusy(false);
            setAsking(false);
          });
        }}
      >
        {confirm ?? label}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
        {keep}
      </Button>
    </>
  );
}
