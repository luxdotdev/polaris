import { describe, expect, test } from "bun:test";
import { jumpToLatest, moreMenu } from "./more.ts";

const noop = () => undefined;

describe("More (ENG-1660)", () => {
  test("a Teammate has nothing in it, so the chrome offers no More", () => {
    expect(moreMenu(false, true, noop, noop)).toBeNull();
  });

  test("the owner gets Share, and Open review once a Turn has ended", () => {
    expect(moreMenu(true, false, noop, noop)?.map((item) => item.label)).toEqual(["Share…"]);
    expect(moreMenu(true, true, noop, noop)?.map((item) => item.label)).toEqual([
      "Open review",
      "Share…",
    ]);
  });
});

describe("Jump to latest (MR-1b)", () => {
  test("animates the scroll, and cuts it under Reduce Motion", () => {
    expect(jumpToLatest(false)).toEqual({ offset: 0, animated: true });
    expect(jumpToLatest(true)).toEqual({ offset: 0, animated: false });
  });
});
