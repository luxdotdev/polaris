import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { midnight, moonlit } from "../tokens";
import { harnessHueSlug, harnessHueToken, HUED_HARNESS_KINDS } from "../tokens/harness";
import { harnessHue, harnessTextVar, hueVar, resolveTint, washVar } from "./hue";

const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");

const assets = readFileSync(new URL("../styles/assets.css", import.meta.url), "utf8");

describe("harnessHue", () => {
  test("takes name, handle and setup from the catalogue, and its hue by kind", () => {
    expect(harnessHue("claude")).toMatchObject({
      name: "Claude Code",
      handle: "@claude",
      hue: "claude-code",
    });
    expect(harnessHue("codex").hue).toBe("codex");
    expect(harnessHue("copilot").setup?.docsUrl).toContain("docs.github.com");
  });

  test("every hued kind has its hue, wash and halo in both themes, and in the Mobile tokens", () => {
    for (const kind of HUED_HARNESS_KINDS) {
      const slug = harnessHueSlug(kind);
      const token = harnessHueToken(kind) ?? "";

      expect(tokens).toContain(`--color-harness-${slug}: light-dark(`);
      expect(assets.match(new RegExp(`--wash-${slug}: url`, "g"))?.length).toBe(3);
      expect(assets.match(new RegExp(`--halo-${slug}: url`, "g"))?.length).toBe(3);
      expect(new Map(Object.entries(midnight)).get(token)).toMatch(/^#[0-9a-f]{6}$/);
      expect(new Map(Object.entries(moonlit)).get(token)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  // Written out by hand: a kind dropped from the source's own list must fail here.
  test.each([
    ["claude", "claude-code", "harnessClaudeCode"],
    ["antigravity", "antigravity", "harnessAntigravity"],
    ["cursor", "cursor", "harnessCursor"],
    ["fx", "fx", "harnessFx"],
    ["copilot", "copilot", "harnessCopilot"],
    ["muse", "muse", "harnessMuse"],
  ] as const)("%s is hued by its kind", (kind, slug, token) => {
    expect(harnessHue(kind).hue).toBe(slug);
    expect(harnessHueToken(kind)).toBe(token);
    expect(resolveTint(kind)).toBe(kind);
    expect(hueVar(kind)).toBe(`var(--color-harness-${slug})`);
    expect(washVar(kind)).toBe(`var(--wash-${slug}, none)`);
  });

  test("an unknown kind is neutral, named by its kind", () => {
    const unknown = harnessHue("aider");

    expect(unknown).toMatchObject({ name: "aider", handle: "@aider", hue: null, setup: null });
    expect(resolveTint("aider")).toBe("neutral");
    expect(hueVar("aider")).toBe("var(--color-text-subtle)");
    expect(washVar("aider")).toBe("none");
  });

  test("Harness text falls back to the hue where no -text token exists", () => {
    expect(harnessTextVar("claude")).toBe(
      "var(--color-harness-claude-code-text, var(--color-harness-claude-code))"
    );
  });
});
