import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "../../../../../../../packages/view-state/src/testing.ts";
import type { ClientCapability } from "../../../../shared/clientCapabilities.ts";
import { scopedResults } from "../ui/prompt/prefix.ts";
import { desktopOnlyItems } from "./desktopOnly.ts";

describe("Desktop App only commands", () => {
  test("a row shows exactly when its capability is off and the query matches it", () => {
    forEveryCombination(
      { terminal: [true, false], editor: [true, false], text: ["", "open term", "editor", "zzz"] },
      ({ terminal, editor, text }) => {
        const caps: Partial<Record<ClientCapability, boolean>> = { terminal, editor };
        const has = (c: ClientCapability) => caps[c] ?? true;
        const shown = desktopOnlyItems(text, has).map((i) => i.feature);

        expect(shown.includes("terminal")).toBe(!terminal && (text === "" || text === "open term"));
        expect(shown.includes("editor")).toBe(!editor && (text === "" || text === "editor"));
      }
    );
  });

  test("the Desktop App, with every capability, lists only the Command Palette under >", () => {
    // The test preload's bridge declares no capabilities, so every one is on, as in the Desktop App.
    expect(scopedResults([], "commands", "open").map((i) => i.kind)).toEqual(["action"]);
  });
});
