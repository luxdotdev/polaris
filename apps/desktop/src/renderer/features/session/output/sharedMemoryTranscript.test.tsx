import "../../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { completedItemView } from "../model/items.ts";
import {
  fxMemoryCall,
  memoryCall,
  memoryResult,
  SYNTHETIC_BODY,
  SYNTHETIC_ID,
  SYNTHETIC_TITLE,
} from "./sharedMemory.testing.ts";
import { MemoryTranscriptEvidence } from "./sharedMemoryEvidence.testing.tsx";

afterEach(cleanup);

test("the Memory disclosure is initially collapsed, count-only, and opens to the original Show raw", () => {
  const screen = render(<MemoryTranscriptEvidence />);

  const summary = screen.getByRole("button", {
    name: "Recalled 1 memory, wrote 1 memory, updated 1 memory, forgot 1 memory",
  });

  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByTestId("polaris-tool")).toBeNull();

  for (const privateValue of [SYNTHETIC_ID, SYNTHETIC_TITLE, SYNTHETIC_BODY])
    expect(screen.container.textContent).not.toContain(privateValue);

  fireEvent.click(summary);
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  const [recall] = screen.getAllByTestId("polaris-tool");

  if (recall === undefined) throw new Error("No recall detail");
  expect(recall.dataset.tool).toBe("recall");
  fireEvent.click(within(recall).getByRole("button", { name: /recall/i }));
  fireEvent.click(within(recall).getByRole("button", { name: "Show raw" }));

  for (const privateValue of [SYNTHETIC_ID, SYNTHETIC_TITLE, SYNTHETIC_BODY])
    expect(recall.textContent).toContain(privateValue);

  fireEvent.click(summary);
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText(SYNTHETIC_BODY, { exact: false })).toBeNull();
});

const RECALLED = `1 saved lesson:\n${SYNTHETIC_ID} · revision 1 · Workspace (ws_2b27786c-69e8-4dce-a11a-fa802df07845) · ${SYNTHETIC_TITLE}\nSource Turn: 50678b1e-27d8-4df7-b6ca-db16f0c39bf4 / turn_9d1bacdd`;

const recalled = memoryResult({ operation: "recall", count: 1 }, RECALLED);

const wrote = memoryResult({ operation: "write", count: 1 }, `Saved ${SYNTHETIC_ID} (revision 1).`);

const recallInput = { query: "release", limit: 3 };

const writeInput = { title: SYNTHETIC_TITLE, body: SYNTHETIC_BODY };

const turns = {
  claude: [
    memoryCall("claude-recall", "recall", recalled, { input: recallInput }),
    memoryCall("claude-remember", "remember", wrote, { input: writeInput }),
  ],
  fx: [
    fxMemoryCall("fx-recall", "recall", recalled, recallInput),
    fxMemoryCall("fx-remember", "remember", wrote, writeInput),
  ],
};

/** The open Memory run's children as they read before Show raw: each line, then its reply. */
const openChildren = (harness: keyof typeof turns) => {
  const screen = render(<MemoryTranscriptEvidence items={turns[harness].map(completedItemView)} />);

  fireEvent.click(screen.getByRole("button", { name: "Recalled 1 memory, wrote 1 memory" }));
  const children = screen.getAllByTestId("polaris-tool");

  for (const child of children) fireEvent.click(within(child).getAllByRole("button")[0]!);

  const text = children.map((child) => [child.dataset.tool, child.textContent]);

  return { screen, children, text };
};

test("fx Memory children read as Claude's do, the recorded envelope only behind Show raw", () => {
  const claude = openChildren("claude").text;

  cleanup();
  const { screen, children, text } = openChildren("fx");

  expect(text).toEqual(claude);
  expect(text.map(([tool]) => tool)).toEqual(["recall", "remember"]);

  for (const hidden of ["mcp_polaris_", '"server"', "_meta", "ws_2b27786c", SYNTHETIC_BODY])
    expect(screen.container.textContent).not.toContain(hidden);

  const [recall] = children;

  if (recall === undefined) throw new Error("No recall detail");
  fireEvent.click(within(recall).getByRole("button", { name: "Show raw" }));
  const raw = within(recall).getByTestId("polaris-tool-raw").textContent;

  for (const recorded of ["mcp_polaris_recall", '"server":"polaris"', "shared-memory-outcome"])
    expect(raw).toContain(recorded);
});
