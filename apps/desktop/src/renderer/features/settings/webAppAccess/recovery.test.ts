import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { codeOf, isCode, recoveryViewOf, refusalLine } from "./recovery.ts";

describe("the recovery code", () => {
  test("is read as Account Settings shows it, however it was typed", () => {
    expect(codeOf("7f3a9 c21e4")).toBe("7F3A9C21E4");
    expect(codeOf("7F3A9-C21E4")).toBe("7F3A9C21E4");
    expect(isCode(codeOf(" 7f3a9c21e4 "))).toBe(true);
  });

  test("is whole only at ten hex digits", () => {
    for (const typed of ["7F3A9C21E", "7F3A9C21E45", "7F3A9C21EG", ""])
      expect(isCode(codeOf(typed))).toBe(false);
  });
});

describe("the recovery form", () => {
  test("every combination of form and action reads one way", () => {
    forEveryCombination(
      {
        open: [true, false],
        typed: ["", "7f3a9 c21e4"],
        action: ["idle", "pending", "done", "failed"],
        refusal: [null, "Couldn't approve the recovery: Code spent."],
      } as const,
      (input) => {
        const view = recoveryViewOf(input);

        if (input.action === "pending") return expect(view).toEqual({ kind: "approving" });

        if (!input.open)
          return expect(view).toEqual({ kind: "closed", approved: input.action === "done" });

        expect(view).toEqual({
          kind: "entering",
          ready: input.typed !== "",
          refusal: input.action === "failed" ? input.refusal : null,
        });
      }
    );
  });

  test("the Host's refusal is said as a sentence in its own words", () => {
    expect(refusalLine("check the recovery code or start again in account settings.")).toBe(
      "Couldn't approve the recovery: Check the recovery code or start again in account settings."
    );
  });
});
