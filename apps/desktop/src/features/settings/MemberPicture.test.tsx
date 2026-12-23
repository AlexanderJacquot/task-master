// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Api, SyncApi } from "../../lib/api";
import { centerSquare } from "../../lib/picture";
import type { Member } from "../../lib/types";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { MemberPicture } from "./MemberPicture";

const me = { id: "m1", name: "Ada Lovelace" };

function member(picture: string | null): Member {
  return {
    ...me,
    role: "member",
    color: null,
    picture,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
  };
}

function setup(picture: string | null) {
  const sent: (Uint8Array | null)[] = [];
  const sync = {
    setMemberPicture: async (bytes: Uint8Array | null) => {
      sent.push(bytes);
      return member(null);
    },
  } as Partial<SyncApi> as SyncApi;
  const api = { sync } as Api;
  const store = createTaskStore(api);
  store.setState({ members: { m1: member(picture) } });
  render(
    <StoreProvider store={store} api={api}>
      <MemberPicture me={me} />
    </StoreProvider>,
  );
  return sent;
}

afterEach(cleanup);

it("offers to add a picture, and to change or remove one", async () => {
  setup(null);
  expect(screen.getByRole("button", { name: "Add a picture…" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  cleanup();

  const sent = setup("b".repeat(64));
  expect(screen.getByRole("button", { name: "Change picture…" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(sent).toEqual([null]));
});

it("says so when the picked file cannot be read as an image", async () => {
  const sent = setup(null);
  const file = new File(["not an image"], "notes.txt", { type: "text/plain" });
  fireEvent.change(screen.getByLabelText("Picture file"), { target: { files: [file] } });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This file is not an image the app can read.",
  );
  expect(sent).toEqual([]);
});

it("takes the middle square of an image", () => {
  expect(centerSquare(400, 300)).toEqual({ x: 50, y: 0, side: 300 });
  expect(centerSquare(300, 400)).toEqual({ x: 0, y: 50, side: 300 });
  expect(centerSquare(128, 128)).toEqual({ x: 0, y: 0, side: 128 });
});
