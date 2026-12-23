import { Diamond } from "lucide-react";
import { cx } from "./ui";

/** The diamond before a milestone's title (ADR 056): hollow once it is reached. */
export function MilestoneMark({ done }: { done: boolean }) {
  return (
    <Diamond
      size={11}
      aria-label="Milestone"
      className={cx("mr-1.5 inline align-[-0.5px] text-rubric", !done && "fill-current")}
    />
  );
}
