import { describe, expect, test } from "bun:test";
import { type CommandOption, matchMenu, promptFor } from "./commands.ts";
import { constellationOption, planDraft, withConstellationEntry } from "./constellation.ts";

const compact: CommandOption = { ...constellationOption, name: "compact", template: null };

describe("/constellation in the composer (ENG-1138)", () => {
  test("the / menu offers it where the Host runs constellations, and only there", () => {
    const names = (available: boolean) =>
      matchMenu("/con", true, withConstellationEntry([compact], available), [])?.options.map(
        (o) => o.name
      ) ?? [];

    expect(names(true)).toEqual(["constellation"]);
    expect(names(false)).toEqual([]);
  });

  test("a Harness's own /constellation wins over Polaris's", () => {
    const own = { ...constellationOption, template: null, source: "user" as const };

    expect(withConstellationEntry([own], true)).toEqual([own]);
  });

  test("the Turn sends a request to plan, followed by what the user typed", () => {
    const options = withConstellationEntry([], true);
    const plain = promptFor("/constellation ", options);

    expect(plain).toStartWith("Plan this as a Polaris constellation");
    expect(plain).toContain("plan tool");
    expect(plain).toEndWith("in parallel.");
    expect(promptFor("/constellation migrate the store to SQLite", options)).toEndWith(
      "in parallel.\n\nmigrate the store to SQLite"
    );
  });

  test("Plan keeps what was already typed after the command", () => {
    expect(planDraft("")).toBe("/constellation ");
    expect(planDraft("  split the importer ")).toBe("/constellation split the importer");
  });
});
