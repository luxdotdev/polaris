import { afterEach, describe, expect, test } from "bun:test";
import { commandShortcut } from "./keymap.ts";
import { setKeybindingOverrides } from "./keybindingResolution.ts";
import {
  applyPreset,
  DEFAULT_VIEWS,
  isCustom,
  setViews,
  toggleView,
  visibleViews,
  type ViewsSetting,
} from "./views.ts";
import { decodeClientSetting } from "./clientSettings.ts";

afterEach(() => {
  setViews(DEFAULT_VIEWS);
  setKeybindingOverrides({});
});

describe("View Presets", () => {
  test.each([
    ["minimal", ["orchestrate", "edit"]],
    ["full-stack", ["orchestrate", "review", "edit", "data", "traces", "requests"]],
    ["security", ["orchestrate", "review", "edit", "vulnerabilities", "exposure"]],
    [
      "all-in",
      [
        "orchestrate",
        "review",
        "edit",
        "data",
        "traces",
        "requests",
        "vulnerabilities",
        "exposure",
      ],
    ],
  ] as const)("%s fills in its views, and is not Custom", (preset, views) => {
    const setting = applyPreset(preset);

    expect(visibleViews(setting)).toEqual(views);
    expect(isCustom(setting)).toBe(false);
  });

  test("Full-stack is the default", () => {
    expect(visibleViews(DEFAULT_VIEWS)).toEqual(visibleViews(applyPreset("full-stack")));
  });

  test("editing a view makes the views Custom, keeping the preset as their origin", () => {
    const edited = toggleView(applyPreset("security"), "traces", true);

    expect(isCustom(edited)).toBe(true);
    expect(edited.preset).toBe("security");
    // The switch keeps its own order, whatever order views were turned on in.
    expect(visibleViews(edited)).toEqual([
      "orchestrate",
      "review",
      "edit",
      "traces",
      "vulnerabilities",
      "exposure",
    ]);
  });

  test("undoing the edit by hand matches the preset again", () => {
    const back = toggleView(toggleView(applyPreset("minimal"), "data", true), "data", false);

    expect(isCustom(back)).toBe(false);
  });

  test("Orchestrate can't be hidden, by the switch or by a stored value", () => {
    expect(visibleViews(toggleView(applyPreset("minimal"), "orchestrate", false))).toContain(
      "orchestrate"
    );
    const stored: ViewsSetting = { preset: "minimal", visible: ["edit"] };

    expect(visibleViews(stored)).toEqual(["orchestrate", "edit"]);
  });

  test("the Client Setting refuses an unknown view or preset", () => {
    expect(() => decodeClientSetting("views", { preset: "everything", visible: [] })).toThrow();
    expect(() =>
      decodeClientSetting("views", { preset: "minimal", visible: ["orchestrate", "chat"] })
    ).toThrow();
    expect(decodeClientSetting("views", { preset: "minimal", visible: ["edit"] })).toEqual({
      preset: "minimal",
      visible: ["edit"],
    });
  });
});

describe("⌘ shortcuts follow position in the visible switch", () => {
  test("under Security, Vulnerabilities is ⌘4 and Exposure ⌘5; Data has none", () => {
    setViews(applyPreset("security"));

    expect(commandShortcut("view.vulnerabilities", "mac")).toBe("⌘4");
    expect(commandShortcut("view.exposure", "mac")).toBe("⌘5");
    expect(commandShortcut("view.data", "mac")).toBe("");
    expect(commandShortcut("view.data", "windows")).toBe("");
    expect(commandShortcut("view.exposure", "windows")).toBe("Alt+5");
  });

  test("under Minimal, Edit is ⌘2; under Full-stack, Data is ⌘4 and Requests ⌘6", () => {
    setViews(applyPreset("minimal"));
    expect(commandShortcut("view.edit", "mac")).toBe("⌘2");
    expect(commandShortcut("view.review", "mac")).toBe("");

    setViews(applyPreset("full-stack"));
    expect(commandShortcut("view.data", "mac")).toBe("⌘4");
    expect(commandShortcut("view.requests", "linux")).toBe("Alt+6");
  });

  test("a user's own binding still wins over a view's position", () => {
    setViews(applyPreset("security"));
    setKeybindingOverrides({ "view.data": "CmdOrCtrl+Shift+D" });

    expect(commandShortcut("view.data", "mac")).toBe("⇧⌘D");
  });
});
