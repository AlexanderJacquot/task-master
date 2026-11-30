import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { create } from "zustand";
import type { NewBoardInput } from "../../store/actions";

const NewBoardDialog = lazy(() => import("./NewBoardDialog"));

const useOpen = create<{ input: NewBoardInput | null }>(() => ({ input: null }));

/** Asks what a new board starts from, then makes and opens it. */
export function newBoard(input: NewBoardInput = {}) {
  useOpen.setState({ input });
}

/** Shows the picker, outside the rows and menus that open it. */
export function NewBoardHost() {
  const input = useOpen((s) => s.input);
  const navigate = useNavigate();
  if (!input) return null;
  return (
    <Suspense fallback={null}>
      <NewBoardDialog
        input={input}
        onOpen={(boardId) =>
          void navigate({ to: "/board/$boardId", params: { boardId }, search: {} })
        }
        onClose={() => useOpen.setState({ input: null })}
      />
    </Suspense>
  );
}
