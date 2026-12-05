import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ItemView, PlanStep } from "../model/items.ts";
import type { LiveWellView } from "../model/liveWell.ts";
import { LiveWell } from "./liveWell.tsx";

afterEach(cleanup);

const done = (id: string): ItemView => ({
  kind: "command",
  id,
  live: false,
  command: `bun test ${id}`,
  output: "ok\n",
  exitCode: 0,
  status: "completed",
});

const writing: ItemView = {
  kind: "files",
  id: "e1",
  live: true,
  changes: [
    {
      path: "src/index.html",
      kind: "modify",
      patch: {
        diff: [
          "@@ -1,3 +1,4 @@",
          ' <body class="x">',
          '-  <main class="grid-2">',
          '+  <main class="variant" data-v="3">',
          '+    <aside class="rail">…</aside>',
          "   <p>",
        ].join("\n"),
        added: 78,
        removed: 12,
        truncated: false,
      },
    },
  ],
  status: "running",
  writing: false,
};

const step = (text: string, status: PlanStep["status"]): PlanStep => ({
  text,
  status,
  detail: status === "in-progress" ? "Writing the third variant" : null,
});

const ctx = { hue: "claude" as const, onOpenDiff: () => {} };

const view = (patch: Partial<LiveWellView>): LiveWellView => ({
  id: "c0",
  summary: "Ran 5 commands",
  finished: ["c0", "c1", "c2", "c3", "c4"].map(done),
  current: [writing],
  plan: null,
  ...patch,
});

test("with a plan: its step count, the steps done, the current step raised with its diff, then the rest", () => {
  const { getByTestId, container } = render(
    <LiveWell
      ctx={ctx}
      well={view({
        plan: {
          step: 3,
          steps: [
            step("Move ENG-177 to In Progress", "completed"),
            step("Read the notes", "completed"),
            step("Write index.html", "in-progress"),
            step("Publish the prototype", "pending"),
          ],
        },
      })}
    />
  );

  const well = getByTestId("live-well");

  expect(within(well).getByTestId("well-head").textContent).toContain("STEP 3 · OF 4");
  const raised = getByTestId("well-current");

  expect(raised.textContent).toContain("Writing the third variant");
  expect(raised.textContent).toContain("Editing index.html");
  expect(
    [...within(raised).getByTestId("well-diff").querySelectorAll("code")].map((c) => c.textContent)
  ).toEqual([
    '  <main class="grid-2">',
    '  <main class="variant" data-v="3">',
    '    <aside class="rail">…</aside>',
  ]);
  // The finished calls hide behind the summary; the plan's steps say what was done.
  expect(container.querySelectorAll("[data-testid=well-call]")).toHaveLength(0);
  expect([...container.querySelectorAll("[data-step]")].map((s) => s.textContent)).toEqual([
    "Move ENG-177 to In Progress",
    "Read the notes",
    "Publish the prototype",
  ]);
});

test("without a plan the last few calls stack over the current one, and the summary opens them all", () => {
  const { getByTestId, getAllByTestId, queryAllByTestId } = render(
    <LiveWell ctx={ctx} well={view({})} />
  );

  expect(getAllByTestId("well-call").map((row) => row.textContent)).toEqual([
    "$ bun test c2",
    "$ bun test c3",
    "$ bun test c4",
  ]);
  fireEvent.click(getByTestId("well-head"));
  expect(queryAllByTestId("well-call")).toHaveLength(0);
  expect(getAllByTestId("command")).toHaveLength(5);
});
