// Creating an epic from its home project: the project page's button, and what the sidebar's
// project menu does with the name typed there.

import { useNavigate } from "@tanstack/react-router";
import { Popover } from "radix-ui";
import { useState } from "react";
import { CrownIcon } from "../../components/TaskIcons";
import { Button, cx, INPUT, MENU } from "../../components/ui";
import type { Project } from "../../lib/types";
import { createEpic } from "../../store/actions";
import { useTaskStore } from "../../store/context";

/** Creates an epic in a project, then opens it. Nothing for an empty name. */
export function useNewEpic() {
  const store = useTaskStore();
  const navigate = useNavigate();
  return async (name: string, projectId: string) => {
    const id = await createEpic(store, name, projectId);
    if (id) void navigate({ to: "/epic/$epicId", params: { epicId: id }, search: {} });
    return id;
  };
}

/** The project page's "New epic": asks for a name, then creates and opens it. */
export function NewEpicButton({ project }: { project: Project }) {
  const newEpic = useNewEpic();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const submit = () => {
    if (!name.trim()) return;
    setOpen(false);
    setName("");
    void newEpic(name, project.id);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button size="sm" title={`Create an epic in ${project.name}`}>
          <CrownIcon size={14} />
          New epic
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="New epic"
          className={cx(MENU, "flex w-72 flex-col gap-2 p-3")}
        >
          <input
            aria-label="Epic name"
            placeholder="Epic name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              submit();
            }}
            className={cx(INPUT, "py-1")}
          />
          <Button
            size="sm"
            variant="primary"
            className="self-end"
            disabled={!name.trim()}
            onClick={submit}
          >
            Create epic
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
