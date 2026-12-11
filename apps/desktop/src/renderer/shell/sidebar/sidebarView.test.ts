import { expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { SidebarBody, sidebarBodyOf } from "./sidebarView.ts";

test("the inbox shows exactly in Needs you, and the placeholder only with nothing chosen (16-3)", () => {
  forEveryCombination(
    { sidebar: ["sessions", "needs-you"], placed: [false, true] },
    ({ sidebar, placed }) => {
      const body = sidebarBodyOf({ sidebar, placed });

      expect(SidebarBody.$is("Inbox")(body)).toBe(sidebar === "needs-you");
      expect(SidebarBody.$is("Placeholder")(body)).toBe(sidebar === "sessions" && !placed);
    }
  );
});
