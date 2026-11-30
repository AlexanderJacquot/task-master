import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { createBoard, duplicateBoard, saveAsTemplate } from "../../store/actions";
import { useTaskStore } from "../../store/context";

/** Copies a board, with what is on it, and opens the copy. */
export function useDuplicateBoard() {
  const store = useTaskStore();
  const navigate = useNavigate();
  return useCallback(
    async (boardId: string) => {
      const id = await duplicateBoard(store, boardId);
      if (id) void navigate({ to: "/board/$boardId", params: { boardId: id }, search: {} });
    },
    [store, navigate],
  );
}

/** Copies a board as a template, and opens that. */
export function useSaveAsTemplate() {
  const store = useTaskStore();
  const navigate = useNavigate();
  return useCallback(
    async (boardId: string) => {
      const id = await saveAsTemplate(store, boardId);
      if (id) void navigate({ to: "/board/$boardId", params: { boardId: id }, search: {} });
    },
    [store, navigate],
  );
}

/** Makes a board from one of the user's templates, in its space, and opens it. */
export function useFromTemplate() {
  const store = useTaskStore();
  const navigate = useNavigate();
  return useCallback(
    async (templateId: string) => {
      const { boards, teamIds } = store.getState();
      const from = boards[templateId];
      if (!from) return;
      const id = await createBoard(store, {
        template: { from: { board: from.id }, name: from.title, background: from.background },
        space: teamIds[from.id] ? "team" : "personal",
      });
      if (id) void navigate({ to: "/board/$boardId", params: { boardId: id }, search: {} });
    },
    [store, navigate],
  );
}
