import { useEffect, useMemo, useRef } from "react";

/**
 * For lists of links dragged with dnd-kit: a drop ends with a click on the dragged link.
 * dnd-kit stops that click's propagation at the window (so React handlers never see it) but
 * not its default action, so the link's href would still navigate. This cancels it natively,
 * before dnd-kit's listener. Call `arm` when a drag starts and `release` when it ends.
 */
export function useDropClickGuard() {
  const droppedAt = useRef(0);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (Date.now() - droppedAt.current < 250) e.preventDefault();
    };
    window.addEventListener("click", onClick, { capture: true });
    return () => window.removeEventListener("click", onClick, { capture: true });
  }, []);
  return useMemo(
    () => ({
      // Armed for the whole drag: the drop's click can arrive before onDragEnd runs.
      arm() {
        droppedAt.current = Number.POSITIVE_INFINITY;
      },
      release() {
        droppedAt.current = Date.now();
      },
    }),
    [],
  );
}
