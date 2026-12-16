import { describe, expect, test } from "bun:test";
import { chromeSurface, type GlassSupport } from "./surface.ts";

const iOS26: GlassSupport = {
  platform: "ios",
  liquidGlass: true,
  glassApi: true,
  reduceTransparency: false,
};

describe("the thread chrome's surface", () => {
  test("stands on Liquid Glass where iOS draws it", () => {
    expect(chromeSurface(iOS26)).toBe("glass");
  });

  test.each<[string, Partial<GlassSupport>]>([
    ["Reduce Transparency is on", { reduceTransparency: true }],
    ["iOS is older than 26", { liquidGlass: false, glassApi: false }],
    ["an iOS 26 beta lacks the glass API", { glassApi: false }],
    ["the app is built without Liquid Glass", { liquidGlass: false }],
    ["on Android", { platform: "android" }],
  ])("falls back to the plain panels when %s", (_, change) => {
    expect(chromeSurface({ ...iOS26, ...change })).toBe("plain");
  });
});
