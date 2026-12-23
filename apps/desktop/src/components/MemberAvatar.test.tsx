// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Api, FilesApi } from "../lib/api";
import type { Member } from "../lib/types";
import { StoreProvider } from "../store/context";
import { createTaskStore } from "../store/store";
import { MemberAvatar, PICTURE_RETRY_MS } from "./MemberAvatar";

const HASH = "a".repeat(64);

const ada: Member = {
  id: "m1",
  name: "Ada Lovelace",
  color: null,
  role: "member",
  picture: HASH,
  created_at: 1,
  updated_at: 1,
  deleted_at: null,
};

function renderAvatar(member: Member, files?: Partial<FilesApi>) {
  const api = { files } as Api;
  const store = createTaskStore(api);
  return render(
    <StoreProvider store={store} api={api}>
      <MemberAvatar member={member} />
    </StoreProvider>,
  );
}

const files = { pictureUrl: (hash: string) => `tm://localhost/member-picture/${hash}` };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the member's picture over their initials", () => {
  const { container } = renderAvatar(ada, files);
  const avatar = screen.getByRole("img", { name: "Assigned to Ada Lovelace" });
  expect(avatar.textContent).toBe("AL");
  const img = container.querySelector("img");
  expect(img?.getAttribute("src")).toBe(`tm://localhost/member-picture/${HASH}`);
  expect(img?.getAttribute("alt")).toBe("");
});

it("shows initials without a picture, or where pictures cannot load", () => {
  const { container, unmount } = renderAvatar({ ...ada, picture: null }, files);
  expect(container.querySelector("img")).toBeNull();
  unmount();
  const noFiles = renderAvatar(ada);
  expect(noFiles.container.querySelector("img")).toBeNull();
  expect(screen.getByRole("img", { name: "Assigned to Ada Lovelace" }).textContent).toBe("AL");
});

it("falls back to initials while the file has not arrived, then tries again", () => {
  vi.useFakeTimers();
  const { container } = renderAvatar(ada, files);
  const img = container.querySelector("img");
  if (!img) throw new Error("no picture");
  fireEvent.error(img);
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("img", { name: "Assigned to Ada Lovelace" }).textContent).toBe("AL");
  act(() => {
    vi.advanceTimersByTime(PICTURE_RETRY_MS[0] ?? 0);
  });
  expect(container.querySelector("img")?.getAttribute("src")).toBe(
    `tm://localhost/member-picture/${HASH}?try=1`,
  );
});
