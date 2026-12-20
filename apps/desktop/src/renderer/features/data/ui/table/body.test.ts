import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { RowsFooter, TableBody, tableBodyOf } from "./body.ts";

const EVERY = {
  described: ["loading", "ready", "failed"],
  describeError: [null, "Not allowed"],
  detail: [false, true],
  view: ["data", "structure"],
  problem: [null, "isn't closed"],
  pages: ["loading", "ready", "failed"],
  pagesError: [null, "statement timeout"],
  rows: [false, true],
  done: [false, true],
} as const;

test("rows on screen are never swapped for a failure, and a later page's failure stays in the footer", () => {
  forEveryCombination(EVERY, (input) => {
    const body = tableBodyOf(input);

    const rowsShown =
      input.described === "ready" &&
      input.detail &&
      input.view === "data" &&
      input.problem === null;

    if (rowsShown && input.rows) expect(body._tag).toBe("Rows");

    if (rowsShown && input.rows && input.pages === "failed")
      expect(body).toEqual(
        TableBody.Rows({
          footer: RowsFooter.MoreFailed({ error: input.pagesError ?? "The query failed" }),
        })
      );
  });
});

test("every combination shows something, and a describe that isn't the table's detail never waits for rows", () => {
  forEveryCombination(EVERY, (input) => {
    const body = tableBodyOf(input);

    if (input.described === "ready" && !input.detail) expect(body._tag).toBe("NoDetail");

    if (input.view === "structure" && input.described === "loading")
      expect(body._tag).toBe("Describing");

    if (TableBody.$is("Rows")(body) && RowsFooter.$is("Loading")(body.footer))
      expect(input.described === "loading" || input.pages === "loading").toBe(true);
  });
});
