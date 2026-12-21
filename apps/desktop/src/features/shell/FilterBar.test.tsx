// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MultiPick } from "./FilterBar";

afterEach(cleanup);

const options = [
  { value: "todo", label: "To do" },
  { value: "prog", label: "In progress" },
  { value: "done", label: "Done" },
];

it("focuses the search box on open and filters options as you type", () => {
  const onChange = vi.fn();
  render(<MultiPick label="Status" options={options} selected={[]} onChange={onChange} />);

  fireEvent.click(screen.getByRole("button", { name: "Filter by status" }));
  const search = screen.getByRole("textbox", { name: "Search status" });
  expect(document.activeElement).toBe(search);

  fireEvent.change(search, { target: { value: "prog" } });
  expect(screen.queryByText("To do")).toBeNull();
  expect(screen.getByText("In progress")).toBeTruthy();
  expect(screen.queryByText("Done")).toBeNull();

  fireEvent.keyDown(search, { key: "Enter" });
  expect(onChange).toHaveBeenCalledWith(["prog"]);

  fireEvent.change(search, { target: { value: "zzz" } });
  expect(screen.getByText("No match")).toBeTruthy();
});

it("clears the search text when closed and reopened", () => {
  render(<MultiPick label="Status" options={options} selected={[]} onChange={() => {}} />);

  const trigger = screen.getByRole("button", { name: "Filter by status" });
  fireEvent.click(trigger);
  const search = screen.getByRole("textbox", { name: "Search status" });
  fireEvent.change(search, { target: { value: "done" } });
  expect(screen.queryByText("To do")).toBeNull();

  fireEvent.keyDown(search, { key: "Escape" });
  fireEvent.click(trigger);
  expect((screen.getByRole("textbox", { name: "Search status" }) as HTMLInputElement).value).toBe(
    "",
  );
  expect(screen.getByText("To do")).toBeTruthy();
});

it("omits the search box when there are no options", () => {
  render(<MultiPick label="Tags" options={[]} selected={[]} onChange={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Filter by tags" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText("Nothing yet")).toBeTruthy();
});

it("offers an Unselect all button when items are selected", () => {
  const onChange = vi.fn();
  render(
    <MultiPick label="Status" options={options} selected={["todo", "done"]} onChange={onChange} />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Filter by status" }));
  fireEvent.click(screen.getByRole("button", { name: "Unselect all" }));
  expect(onChange).toHaveBeenCalledWith([]);
});

it("hides Unselect all when nothing is selected", () => {
  render(<MultiPick label="Status" options={options} selected={[]} onChange={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Filter by status" }));
  expect(screen.queryByRole("button", { name: "Unselect all" })).toBeNull();
});
