import { lazy, Suspense } from "react";
import { create } from "zustand";
import type { ShareDialogProps } from "./ShareDialog";

// Loaded when something is shared: a personal instance never does (ADR 033).
const ShareDialog = lazy(() => import("./ShareDialog"));

const useShare = create<{ open: Pick<ShareDialogProps, "kind" | "id"> | null }>(() => ({
  open: null,
}));

/** Shares a personal project or board to the team, asking first where boards go along. */
export function shareToTeam(kind: ShareDialogProps["kind"], id: string) {
  useShare.setState({ open: { kind, id } });
}

/** Shows the share dialog, outside the rows and menus that open it. */
export function ShareHost() {
  const open = useShare((s) => s.open);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <ShareDialog {...open} onClose={() => useShare.setState({ open: null })} />
    </Suspense>
  );
}
