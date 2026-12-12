/** A tool call's row (12-3): a failed call opens on its error, also when it failed on screen. */
import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TurnItem } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { clearCollapseChoices } from "../model/collapse.ts";
import { completedItemView, type ItemView } from "../model/items.ts";
import { Tool } from "./tool.tsx";
import { toolMarkOf, toolRowOf } from "./toolRow.ts";

afterEach(() => {
  cleanup();
  clearCollapseChoices();
});

type ToolView = Extract<ItemView, { kind: "tool" }>;

type Status = ToolView["status"];

const call = (id: string, status: Status): ToolView => {
  const view = completedItemView(
    TurnItem.cases.ToolCall.make({
      id,
      name: "search_docs",
      kind: "read",
      input: { query: "pairing" },
      output: status === "running" ? null : "Pairing failed: no such Host",
      status,
    })
  );

  if (view.kind !== "tool") throw new Error("not a tool row");

  return view;
};

test("a call that fails while it is on screen opens on its error", () => {
  const view = render(<Tool item={call("call-fails-live", "running")} hue="codex" />);

  expect(screen.queryByTestId("tool-show-raw")).toBeNull();
  view.rerender(<Tool item={call("call-fails-live", "failed")} hue="codex" />);

  expect(screen.getByText("Pairing failed: no such Host")).not.toBeNull();
});

test("the user's fold wins over the open a failure asks for", () => {
  render(<Tool item={call("call-folded", "failed")} hue="codex" />);
  fireEvent.click(screen.getByRole("button", { name: "Hide details" }));

  expect(screen.queryByTestId("tool-show-raw")).toBeNull();
});

test("a declined call says so once, folded, without the failed mark", () => {
  render(<Tool item={call("call-declined", "declined")} hue="codex" />);
  const row = screen.getByTestId("tool-call");

  expect(row.querySelector(".text-failed")).toBeNull();
  expect(screen.queryByTestId("tool-show-raw")).toBeNull();
  expect(screen.getAllByText("declined")).toHaveLength(1);
});

test("a call opens exactly when it isn't running and the user, or else a failure, says so", () => {
  forEveryCombination(
    {
      status: ["running", "completed", "failed", "declined"],
      choice: [null, false, true],
    },
    ({ status, choice }) => {
      const view = toolRowOf({ status, choice });
      const asked = choice ?? status === "failed";

      expect(Predicate.isTagged(view, "Open")).toBe(status !== "running" && asked);
      expect(Predicate.isTagged(view, "Running")).toBe(status === "running");
      expect(Predicate.isTagged(view, "Folded")).toBe(status !== "running" && !asked);
    }
  );
});

test("each call carries exactly the mark its status, and a Constellation tool, say", () => {
  forEveryCombination(
    { status: ["running", "completed", "failed", "declined"], polaris: [false, true] },
    ({ status, polaris }) => {
      const mark = toolMarkOf(status, polaris);

      expect(Predicate.isTagged(mark, "Failed")).toBe(status === "failed");
      expect(Predicate.isTagged(mark, "Live")).toBe(status === "running");
      expect(Predicate.isTagged(mark, "Polaris")).toBe(status === "completed" && polaris);
      expect(Predicate.isTagged(mark, "Done")).toBe(status === "completed" && !polaris);
      expect(Predicate.isTagged(mark, "Declined")).toBe(status === "declined");
    }
  );
});
