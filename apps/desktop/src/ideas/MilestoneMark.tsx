import { Diamond } from "lucide-react";
import { cx } from "../components/ui";

/** The diamond before a milestone's title: filled while it is ahead, an outline once done. */
export function MilestoneMark({ done = false }: { done?: boolean }) {
  return (
    <Diamond
      size={11}
      aria-label="Milestone"
      className={cx("mr-1.5 inline align-[-0.5px] text-rubric", !done && "fill-current")}
    />
  );
}
