import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { beforeOf, centreOf, staleOf } from "./centreView.ts";

test("before the diff: a failure always shows, and Reading only while something is read", () => {
  forEveryCombination(
    { diff: ["idle", "loading", "failed", "ready"], placeholder: [false, true] },
    ({ diff, placeholder }) => {
      const tag = beforeOf({ diff, placeholder, failure: "git exited 128" })._tag;

      expect(tag === "Failed").toBe(diff === "failed");
      expect(tag === "Reading").toBe(diff === "loading" && !placeholder);
      // The parent's sentence ("No turns yet", a checkout wait) wins over the diff's own message.
      expect(tag === "Placeholder").toBe(placeholder && diff !== "failed");
      expect(tag === "Ready").toBe(diff === "ready" && !placeholder);
      expect(tag === "NoSource").toBe(diff === "idle" && !placeholder);
    }
  );
});

const INPUTS = {
  pane: ["diff", "message"],
  schema: ["closed", "shown", "reading", "failed", "absent"],
  timings: ["closed", "shown", "absent"],
} as const;

test("the diff shows exactly when nothing stands in for it and it has files to draw", () => {
  forEveryCombination(INPUTS, (input) => {
    const tag = centreOf(input)._tag;
    const schemaHolds = input.schema !== "closed" && input.schema !== "absent";
    const standsIn = schemaHolds || input.timings === "shown";

    expect(tag === "Diff").toBe(!standsIn && input.pane === "diff");
    expect(tag === "Message").toBe(!standsIn && input.pane === "message");
  });
});

test("an open Schema Diff holds the pane while its answer is read or failed, never the file diff", () => {
  forEveryCombination(INPUTS, (input) => {
    const tag = centreOf(input)._tag;

    expect(tag === "SchemaReading").toBe(input.schema === "reading");
    expect(tag === "SchemaFailed").toBe(input.schema === "failed");
    expect(tag === "Schema").toBe(input.schema === "shown");
    expect(tag === "Timings").toBe(
      input.timings === "shown" && (input.schema === "closed" || input.schema === "absent")
    );
  });
});

test("an open flag is closed exactly when it has nothing to show, so it never jumps back later", () => {
  forEveryCombination(INPUTS, (input) => {
    const stale = staleOf(input);
    const tag = centreOf(input)._tag;

    expect(stale.schema).toBe(input.schema === "absent");
    expect(stale.timings).toBe(input.timings === "absent");

    if (stale.schema) expect(tag.startsWith("Schema")).toBe(false);

    if (stale.timings) expect(tag).not.toBe("Timings");
  });
});
