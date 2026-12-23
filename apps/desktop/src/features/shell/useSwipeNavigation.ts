import { useEffect } from "react";
import { scrollsSideways, swipeRecognizer } from "../../lib/swipe";

/**
 * macOS: a two-finger swipe goes back or forward at once, like a mouse's back and forward
 * buttons (which the webview already turns into the same `history` calls). A pane that can
 * scroll sideways and a canvas that pans keep the swipe, and an open dialog ignores it.
 */
export function useSwipeNavigation() {
  useEffect(() => {
    if (!navigator.userAgent.includes("Macintosh")) return;
    const recognize = swipeRecognizer();
    const wheel = (e: WheelEvent) => {
      // Zooming, and a mouse wheel turned sideways with Shift.
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target instanceof Element ? e.target : null;
      const { swipe, claimed } = recognize({
        dx: e.deltaX,
        dy: e.deltaY,
        at: e.timeStamp,
        taken: () =>
          e.defaultPrevented ||
          // Dialogs and menus are mounted beside the app's root.
          !target?.closest("#root") ||
          scrollsSideways(target, e.deltaX),
      });
      // The rest of the stroke and its momentum arrive over the next page: not for its panes.
      if (claimed && e.cancelable) e.preventDefault();
      if (swipe === "back") window.history.back();
      if (swipe === "forward") window.history.forward();
    };
    window.addEventListener("wheel", wheel, { passive: false });
    return () => window.removeEventListener("wheel", wheel);
  }, []);
}
