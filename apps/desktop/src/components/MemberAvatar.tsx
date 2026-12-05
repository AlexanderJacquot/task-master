// A team member's avatar: their initials in a circle of their color (ADR 033). Members have
// no picture yet; a member without a color gets a steady one from their id, so people stay
// apart at a glance.

import { initials, memberColor } from "../lib/team";
import type { Member } from "../lib/types";
import { useStoreState } from "../store/context";
import { cx } from "./ui";

const SIZES = {
  sm: "size-[18px] text-[9px]",
  md: "size-7 text-[11px]",
} as const;

export function MemberAvatar({
  member,
  size = "sm",
  decorative = false,
  className,
}: {
  /** `undefined`: a removed member, shown as "Former member". */
  member: Pick<Member, "id" | "name" | "color"> | undefined;
  size?: keyof typeof SIZES;
  /** Beside the name already: hidden from screen readers. */
  decorative?: boolean;
  className?: string;
}) {
  const name = member?.name ?? "Former member";
  return (
    <span
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": `Assigned to ${name}`, title: name })}
      className={cx(
        "grid shrink-0 place-items-center rounded-full font-semibold text-white select-none",
        member ? "" : "bg-ink-3",
        SIZES[size],
        className,
      )}
      style={member ? { backgroundColor: memberColor(member) } : undefined}
    >
      {member ? initials(name) : "?"}
    </span>
  );
}

/** The avatar of a task's assignee, read from the store; nothing when it has none. */
export function AssigneeAvatar({
  assigneeId,
  size,
  className,
}: {
  assigneeId: string | null | undefined;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const member = useStoreState((s) => (assigneeId ? s.members[assigneeId] : undefined));
  if (!assigneeId) return null;
  return <MemberAvatar member={member} size={size} className={className} />;
}
