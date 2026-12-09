import { describe, expect, test } from "bun:test";
import { ids, place, session } from "../../model/fixtures.testing.ts";
import type { PlaceItem } from "../../model/types.ts";
import { HOST_PLACE, WORKSPACE_PLACE } from "../items.ts";
import { COMMAND_PALETTE_ACTION, scopedResults, scopeEmpty } from "./prefix.ts";

const host = (name: string): PlaceItem => ({ ...place(`host-${name}`, name), placeId: HOST_PLACE });

const workspace = (name: string): PlaceItem => ({
  ...place(`ws-${name}`, name),
  placeId: `${WORKSPACE_PLACE}:${name}`,
});

const items = [
  session("laptop notes", { title: "laptop notes" }),
  host("laptop"),
  host("build-box"),
  workspace("billing-api"),
  workspace("webapp"),
  place("settings-appearance", "Appearance"),
];

describe("prefixes narrow the prompt to one kind", () => {
  test("@ lists every host while empty, and only hosts once typed", () => {
    expect(ids(scopedResults(items, "host", ""))).toEqual([
      "place:host-laptop",
      "place:host-build-box",
    ]);
    expect(ids(scopedResults(items, "host", "lap"))).toEqual(["place:host-laptop"]);
  });

  test("# lists workspaces, best match first", () => {
    expect(ids(scopedResults(items, "workspace", "ap"))).toEqual([
      "place:ws-billing-api",
      "place:ws-webapp",
    ]);
  });

  test("> offers the Command Palette whatever is typed", () => {
    expect(ids(scopedResults(items, "commands", "reload"))).toEqual([COMMAND_PALETTE_ACTION]);
  });

  test("? lists no rows: the keys list stands in for them", () => {
    expect(scopedResults(items, "keys", "")).toEqual([]);
  });

  test("an empty scope says what is missing, plainly", () => {
    expect(scopeEmpty("host", "zz")).toBe("No host matches “zz”");
    expect(scopeEmpty("workspace", "")).toBe("No workspaces yet");
  });
});
