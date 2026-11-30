import { useMemo } from "react";
import { mentionParts } from "../lib/mentions";
import { useStoreState } from "../store/context";

/** What someone wrote, with the members it mentions set apart. */
export function CommentBody({ body }: { body: string }) {
  const members = useStoreState((s) => s.members);
  const list = useMemo(() => Object.values(members), [members]);
  return (
    <p className="text-[13px] wrap-anywhere whitespace-pre-wrap text-ink">
      {mentionParts(body, list).map((part, i) =>
        part.mention ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed body
          <span key={i} className="rounded bg-accent/15 px-0.5 font-medium">
            {part.text}
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed body
          <span key={i}>{part.text}</span>
        ),
      )}
    </p>
  );
}
