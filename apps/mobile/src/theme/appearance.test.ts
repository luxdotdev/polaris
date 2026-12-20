import { describe, expect, test } from "bun:test";
import {
  type Appearance,
  type AppearanceStore,
  defaultAppearance,
  devAppearanceLink,
  loadAppearance,
  type MotionPreference,
  resolveReducedMotion,
  resolveTheme,
  saveAppearance,
  type ThemeName,
  themes,
} from "./appearance.ts";
import { light, midnight, moonlit } from "@polaris/ui/tokens";

const memoryStore = (initial: string | null = null): AppearanceStore & { text: string | null } => {
  const store = {
    text: initial,
    read: () => store.text,
    write: async (text: string) => {
      store.text = text;
    },
  };

  return store;
};

describe("appearance persistence", () => {
  test("a fresh phone follows the system's appearance with Midnight as its dark, and Reduce Motion", () => {
    expect(loadAppearance(memoryStore())).toEqual({
      theme: "system",
      darkTheme: "midnight",
      motion: "system",
    });
  });

  test("a saved theme, dark and motion come back on the next launch", async () => {
    const store = memoryStore();

    await saveAppearance(store, { theme: "light", darkTheme: "moonlit", motion: "reduced" });

    expect(loadAppearance(store)).toEqual({
      theme: "light",
      darkTheme: "moonlit",
      motion: "reduced",
    });
  });

  test("a choice saved before the light theme keeps its dark and follows the system", () => {
    expect(loadAppearance(memoryStore('{"theme":"moonlit","motion":"reduced"}'))).toEqual({
      theme: "system",
      darkTheme: "moonlit",
      motion: "reduced",
    });
  });

  test("an unreadable choice falls back alone; a broken file or failed read falls back whole", () => {
    expect(
      loadAppearance(memoryStore('{"theme":"dark","darkTheme":"dusk","motion":"wobbly"}'))
    ).toEqual({ theme: "dark", darkTheme: "midnight", motion: "system" });
    expect(loadAppearance(memoryStore("{not json"))).toEqual(defaultAppearance);
    expect(
      loadAppearance({
        read: () => {
          throw new Error("no document directory");
        },
        write: async () => undefined,
      })
    ).toEqual(defaultAppearance);
  });
});

describe("the theme on screen", () => {
  test.each<["system" | "light" | "dark", "light" | "dark" | null, ThemeName]>([
    ["system", "light", "light"],
    ["system", "dark", "moonlit"],
    ["system", null, "moonlit"],
    ["light", "dark", "light"],
    ["dark", "light", "moonlit"],
  ])("%s with iOS in %p shows %s", (theme, system, name) => {
    expect(resolveTheme({ theme, darkTheme: "moonlit" }, system)).toBe(name);
  });

  test("the system's light appearance picks the desktop light palette's tokens", () => {
    const colours = (system: "light" | "dark") => themes[resolveTheme(defaultAppearance, system)];

    expect(colours("light")).toMatchObject(light);
    expect(colours("light").ground).not.toBe(midnight.ground);
    expect(colours("dark")).toMatchObject(midnight);
    expect(themes[resolveTheme({ theme: "dark", darkTheme: "moonlit" }, "light")]).toMatchObject(
      moonlit
    );
  });
});

describe("reduced motion", () => {
  test.each<[MotionPreference, boolean, boolean]>([
    ["system", false, false],
    ["system", true, true],
    ["reduced", false, true],
    ["reduced", true, true],
    ["full", false, false],
    ["full", true, false],
  ])("%s with iOS Reduce Motion %p is reduced: %p", (motion, system, reduced) => {
    expect(resolveReducedMotion(motion, system)).toBe(reduced);
  });
});

describe("development links", () => {
  test.each<[string, Partial<Appearance> | null]>([
    ["polaris://dev/theme/moonlit", { theme: "dark", darkTheme: "moonlit" }],
    ["polaris://dev/theme/light", { theme: "light" }],
    ["polaris://dev/theme/system", { theme: "system" }],
    ["polaris://dev/motion/reduced", { motion: "reduced" }],
    ["polaris://dev/theme/daylight", null],
    ["polaris://session/abc", null],
  ])("%s", (url, change) => {
    expect(devAppearanceLink(url)).toEqual(change);
  });
});
