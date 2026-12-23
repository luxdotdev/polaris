import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PolarisApi } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { PLACES } from "../../mission-control/places/index.ts";
import { searchSettings } from "./search.ts";
import { DESKTOP_SETTING_TITLES, SETTING_TITLES } from "./settingTitles.ts";

afterEach(() => standInBridge(null));

const found = (query: string) => searchSettings(PLACES, query);

const first = (query: string) => found(query)[0];

describe("searching Settings", () => {
  test("a section's own name comes before sections that only mention the word", () => {
    expect(first("terminal")).toEqual({ section: "terminal", name: "Terminal", setting: null });
    expect(first("usage")?.section).toBe("usage");
  });

  test("a setting finds its page and is named", () => {
    expect(first("VIM")).toEqual({ section: "editor", name: "Editor", setting: "Vim mode" });
    expect(first("merged delete")?.setting).toBe("Delete merged branches");
  });

  test("a keyword finds its page without naming a setting", () => {
    expect(first("otel")).toEqual({ section: "traces", name: "Traces", setting: null });
  });

  test("every word must match, and a blank query finds nothing", () => {
    expect(found("vim zebra")).toEqual([]);
    expect(found("   ")).toEqual([]);
  });

  test("a typed curly apostrophe matches", () => {
    expect(first("turn’s first")?.setting).toBe("Open output on a turn's first edit");
  });

  test("the word settings doesn't match every section", () => {
    expect(found("settings").length).toBeLessThan(3);
  });

  test("the Web App finds neither the sections nor the settings it hides", () => {
    const api: PolarisApi = {
      capabilities: { localHostRpcs: false, terminal: false },
      request: () => new Promise(() => undefined),
      subscribe: () => () => undefined,
      onAppEvent: () => () => undefined,
    };

    standInBridge(api);

    expect(found("terminal").some((m) => m.section === "terminal")).toBe(false);
    expect(found("quiet my phone")).toEqual([]);
  });
});

test("every listed setting is still a title on a page", async () => {
  const features = join(import.meta.dir, "../..");
  const sources: Array<string> = [];

  for await (const file of new Bun.Glob(
    "{settings,machines,attachments,devices,extensions,traces,command-install}/**/*.tsx"
  ).scan(features)) {
    if (!/test|preview/i.test(file)) sources.push(await Bun.file(join(features, file)).text());
  }

  const source = sources.join("\n");
  const titles = [SETTING_TITLES, DESKTOP_SETTING_TITLES].flatMap((t) => Object.values(t).flat());

  expect(titles.filter((title) => !source.includes(title))).toEqual([]);
});
