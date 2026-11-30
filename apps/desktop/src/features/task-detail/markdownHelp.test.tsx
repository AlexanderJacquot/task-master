// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../lib/api";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { DescriptionEditor } from "./DescriptionEditor";
import { CHEATSHEET } from "./MarkdownHelp";
import { MarkdownView } from "./MarkdownView";

afterEach(cleanup);

const api = {} as Api;

function renderEditor(autoFocus = false) {
  const saves: string[] = [];
  render(
    <StoreProvider store={createTaskStore(api)} api={api}>
      <DescriptionEditor
        value="hello"
        onSave={(text) => saves.push(text)}
        attachments={{}}
        actions={{}}
        autoFocus={autoFocus}
      />
    </StoreProvider>,
  );
  return saves;
}

describe("the markdown cheatsheet", () => {
  it("opens from a rendered text and lists every entry", () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Markdown cheatsheet" }));
    const sheet = screen.getByRole("dialog", { name: "Markdown cheatsheet" });
    for (const { name } of CHEATSHEET) expect(sheet.textContent).toContain(name);
    expect(sheet.textContent).toContain("[[");
    // No uploader here: nothing is promised about files.
    expect(sheet.textContent).not.toContain("Paste or drop");
  });

  it("leaves the editor open and focused, and closes with Escape first", async () => {
    renderEditor(true);
    const editor = document.querySelector<HTMLElement>(".cm-content");
    await waitFor(() => expect(document.activeElement).toBe(editor));
    const button = screen.getByRole("button", { name: "Markdown cheatsheet" });
    // The press is cancelled, so a browser does not move the focus.
    expect(fireEvent.mouseDown(button)).toBe(false);
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: "Markdown cheatsheet" })).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Markdown cheatsheet" })).toBeNull();
    expect(document.querySelector(".cm-content")).toBe(editor);
    expect(document.activeElement).toBe(editor);
  });

  it("shows only syntax the app renders", () => {
    const { container } = render(
      <StoreProvider store={createTaskStore(api)} api={api}>
        <MarkdownView
          source={CHEATSHEET.map((e) => e.source).join("\n\n")}
          attachments={{}}
          actions={{}}
        />
      </StoreProvider>,
    );
    for (const tag of "h1 h2 h3 strong em del ul ol a blockquote code pre table hr".split(" "))
      expect(container.querySelector(tag), tag).not.toBeNull();
    expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
  });
});
