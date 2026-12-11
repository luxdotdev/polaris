import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { midnight, moonlit } from "../tokens";
import { harnessHueSlug, harnessHueToken, HUED_HARNESS_KINDS } from "../tokens/harness";
import { harnessHue, harnessTextVar, hueVar, resolveTint, washVar } from "./hue";

const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");

const assets = readFileSync(new URL("../styles/assets.css", import.meta.url), "utf8");

describe("harnessHue", () => {
  test("takes name, handle and hue from the catalogue", () => {
    expect(harnessHue("claude")).toMatchObject({
      name: "Claude Code",
      handle: "@claude",
      hue: "claude-code",
    });
    expect(harnessHue("codex").hue).toBe("codex");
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

  test("Antigravity CLI, Cursor CLI and fx are hued by kind, before the catalogue lists them", () => {
    expect(harnessHue("antigravity").hue).toBe("antigravity");
    expect(resolveTint("cursor")).toBe("cursor");
    expect(hueVar("cursor")).toBe("var(--color-harness-cursor)");
    expect(washVar("antigravity")).toBe("var(--wash-antigravity, none)");
    expect(harnessHueToken("claude")).toBe("harnessClaudeCode");
    expect(hueVar("fx")).toBe("var(--color-harness-fx)");
    expect(harnessHueToken("fx")).toBe("harnessFx");
  });

  test("GitHub Copilot CLI takes its chartreuse, named from the catalogue", () => {
    expect(midnight.harnessCopilot).toBe("#b8d94c");
    expect(moonlit.harnessCopilot).toBe("#b8d94c");
    expect(harnessHue("copilot")).toMatchObject({
      name: "GitHub Copilot CLI",
      handle: "@copilot",
      hue: "copilot",
    });
    expect(harnessHue("copilot").setup?.docsUrl).toContain("docs.github.com");
    expect(resolveTint("copilot")).toBe("copilot");
    expect(washVar("copilot")).toBe("var(--wash-copilot, none)");
  });

  test("Muse Code has a blue identity hue", () => {
    expect(midnight.harnessMuse).toBe("#4c8dff");
    expect(moonlit.harnessMuse).toBe("#4c8dff");
    expect(harnessHue("muse").hue).toBe("muse");
    expect(harnessHueToken("muse")).toBe("harnessMuse");
    expect(hueVar("muse")).toBe("var(--color-harness-muse)");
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
