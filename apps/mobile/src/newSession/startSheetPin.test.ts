import { describe, expect, test } from "bun:test";
import { Model, ModelId } from "@polaris/protocol";
import { tapPicks } from "../composer/modelSheet.ts";
import { daybreakPin } from "./startSheetPin.ts";

const model = (id: string) =>
  Model.make({
    id: ModelId.make(id),
    name: id,
    description: null,
    isDefault: true,
    efforts: [],
    defaultEffort: null,
    daybreak: "available",
  });

describe("daybreakPin", () => {
  const shown = model("gpt-default");

  test("pins the displayed default when Daybreak goes on with no chosen Model", () => {
    expect(daybreakPin({ on: true, chosen: null, shown })).toBe(shown);
  });

  test("pins nothing when off, or when a Model is already chosen", () => {
    expect(daybreakPin({ on: false, chosen: null, shown })).toBeNull();
    expect(daybreakPin({ on: true, chosen: model("other"), shown })).toBeNull();
  });
});

describe("tapPicks", () => {
  const shown = model("gpt-default");

  test("a tap on the displayed default picks it only while it is a default", () => {
    expect(tapPicks({ model: shown, reselect: true }, shown)).toBe(true);
    expect(tapPicks({ model: shown, reselect: false }, shown)).toBe(false);
    expect(tapPicks({ model: shown }, model("x"))).toBe(true);
  });
});
