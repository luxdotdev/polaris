import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { StatusLines } from "./RiskFooter.tsx";

afterEach(cleanup);

// ENG-1283 Q1-A: a card's status footer is a sentence-case caption, not mono caps.
test("the footer's status is a caption with tabular figures, over the cost line once done", () => {
  const { rerender } = render(
    <StatusLines status="12 files · 3 findings · 1 dismissed" cost="Codex · 1m 20s · $0.42" />
  );

  const status = screen.getByTestId("risk-status");

  expect(status.textContent).toBe("12 files · 3 findings · 1 dismissed");
  expect(status.className).not.toMatch(/uppercase|font-mono/);
  expect(status.className).toMatch(/(^|\s)tabular(\s|$)/);
  expect(screen.getByTestId("risk-cost").textContent).toBe("Codex · 1m 20s · $0.42");

  rerender(<StatusLines status="12 files · 3 findings" cost={null} />);
  expect(screen.queryByTestId("risk-cost")).toBeNull();
});
