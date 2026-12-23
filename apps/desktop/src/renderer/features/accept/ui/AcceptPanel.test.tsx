import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { wellAround } from "../../../test/wells.testing.ts";
import { AcceptStates } from "../preview/Preview.tsx";

beforeEach(() => {
  render(<AcceptStates />);
});

afterEach(cleanup);

test("a draft being written or refused sits in a flat well inside the popover (ENG-1316)", () => {
  const flat = { outlined: false, raised: true };

  expect(wellAround(screen.getByText("Claude Code is drafting the message…"))).toEqual(flat);
  expect(wellAround(screen.getByText("Draft again"))).toEqual(flat);
});

test("the commit message is a field, so its well keeps the outline (ENG-1316)", () => {
  const [title] = screen.getAllByTestId("accept-commit-title");

  if (title === undefined) throw new Error("no message well");
  expect(wellAround(title).outlined).toBe(true);
});
