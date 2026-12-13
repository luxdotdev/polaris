import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { expect, test } from "bun:test";
import { fileBodyOf, type LoadStatus } from "./fileBody.ts";

const STATUSES: LoadStatus[] = [
  "none",
  "loading",
  "ready",
  "binary",
  "too-large",
  "missing",
  "error",
];

test("the Editor pane shows each body exactly when the file and pane say so (05-10)", () => {
  forEveryCombination(
    {
      status: STATUSES,
      rendered: [false, true],
      comparing: [false, true],
      agent: [false, true],
      banner: [false, true],
    },
    (input) => {
      const shown = fileBodyOf(input);
      const is = (tag: typeof shown.body._tag) => Predicate.isTagged(shown.body, tag);
      const ready = input.status === "ready";

      expect(is("Binary")).toBe(input.status === "binary");
      // A notice fills the area alone: never beside code, a preview or Compare.
      expect(is("Notice")).toBe(!ready && input.status !== "binary");
      expect(is("Compare")).toBe(ready && input.comparing);
      expect(is("Markdown")).toBe(ready && !input.comparing && input.rendered);
      expect(is("Code")).toBe(ready && !input.comparing && !input.rendered);
      // Stop and Follow stay in reach while an agent edits, in the Markdown preview too.
      expect(shown.strip === "agent").toBe(input.agent);
      expect(shown.decision === "banner").toBe(input.banner);
    }
  );
});
