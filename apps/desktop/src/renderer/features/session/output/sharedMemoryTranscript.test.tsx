import "../../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { SYNTHETIC_BODY, SYNTHETIC_ID, SYNTHETIC_TITLE } from "./sharedMemory.testing.ts";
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
