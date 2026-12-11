import { describe, expect, test } from "bun:test";
import { group, summary, walkthrough, withWalkthrough } from "../review.testing.ts";
import { walkthroughCaption, walkthroughLine } from "./walkthrough.ts";

describe("the walkthrough line", () => {
  test("counts the intent groups once ready, and opens them", () => {
    const line = walkthroughLine(withWalkthrough(walkthrough("ready", [group("a"), group("b")])));

    expect(line?.text).toBe("Walkthrough · 2 intent groups");
    expect(line?.groups?.length).toBe(2);
  });

  test("says where it is before then, and opens nothing", () => {
    expect(walkthroughLine(withWalkthrough(walkthrough("writing")))).toEqual({
      text: "Walkthrough · writing…",
      groups: null,
    });
  });

  test("is absent when the walkthrough is off or the host sends none", () => {
    expect(walkthroughLine(withWalkthrough(walkthrough("off")))).toBeNull();
    expect(walkthroughLine(summary("completed"))).toBeNull();
  });

  test("the sheet's caption counts the groups that need extra care", () => {
    expect(walkthroughCaption(24, [group("a", true), group("b"), group("c")])).toBe(
      "Turn 24 · 3 intent groups · 1 needs extra care"
    );
    expect(walkthroughCaption(3, [group("a")])).toBe("Turn 3 · 1 intent group");
  });
});
