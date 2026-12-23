/** The number at the end of a sidebar row, in a soft pill; nothing when there is none to show. */
export function SidebarCount({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <span className="h-[18px] min-w-5 shrink-0 rounded-full bg-ink/8 px-[5px] text-center text-[11.5px] text-ink-2 leading-[18px] tabular-nums">
      {count}
    </span>
  );
}
