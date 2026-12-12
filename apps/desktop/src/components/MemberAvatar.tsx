// A team member's avatar (ADR 033, ADR 047): their picture when they set one and its file
// is on this device, else their initials in a circle of their color. A member without a
// color gets a steady one from their id, so people stay apart at a glance.

import { useEffect, useState } from "react";
import { initials, memberColor } from "../lib/team";
import type { Member } from "../lib/types";
import { useOptionalApi, useStoreState } from "../store/context";
import { cx } from "./ui";

const SIZES = {
  sm: "size-[18px] text-[9px]",
  md: "size-7 text-[11px]",
  lg: "size-14 text-xl",
} as const;

/**
 * Waits before loading a picture again that failed: its file has not arrived yet (it comes
 * with the team's next sync round), so the initials show until it does.
 */
export const PICTURE_RETRY_MS = [5_000, 15_000, 60_000, 300_000];

/** The picture's URL, or `undefined` while it cannot show: none, no files, or failed. */
function usePicture(hash: string | null | undefined): {
  src: string | undefined;
  onError: () => void;
} {
  const files = useOptionalApi()?.files;
  const url = hash ? files?.pictureUrl?.(hash) : undefined;
  const [attempt, setAttempt] = useState({ url, tries: 0, failed: false });
  if (attempt.url !== url) setAttempt({ url, tries: 0, failed: false });
  const { failed, tries } = attempt;
  useEffect(() => {
    if (!failed || tries >= PICTURE_RETRY_MS.length) return;
    const timer = setTimeout(
      () => setAttempt((a) => ({ ...a, tries: a.tries + 1, failed: false })),
      PICTURE_RETRY_MS[tries],
    );
    return () => clearTimeout(timer);
  }, [failed, tries]);
  return {
    // A new query each try, so the webview asks again (the `tm:` handler reads the path).
    src: url && !failed ? (tries ? `${url}?try=${tries}` : url) : undefined,
    onError: () => setAttempt((a) => (a.url === url ? { ...a, failed: true } : a)),
  };
}

export function MemberAvatar({
  member,
  size = "sm",
  decorative = false,
  className,
}: {
  /** `undefined`: a removed member, shown as "Former member". */
  member: (Pick<Member, "id" | "name" | "color"> & { picture?: string | null }) | undefined;
  size?: keyof typeof SIZES;
  /** Beside the name already: hidden from screen readers. */
  decorative?: boolean;
  className?: string;
}) {
  const name = member?.name ?? "Former member";
  const picture = usePicture(member?.picture);
  return (
    <span
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": `Assigned to ${name}`, title: name })}
      className={cx(
        "relative grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold text-white select-none",
        member ? "" : "bg-ink-3",
        SIZES[size],
        className,
      )}
      style={member ? { backgroundColor: memberColor(member) } : undefined}
    >
      {member ? initials(name) : "?"}
      {picture.src && (
        <img
          src={picture.src}
          alt=""
          draggable={false}
          onError={picture.onError}
          className="absolute inset-0 size-full object-cover"
        />
      )}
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
