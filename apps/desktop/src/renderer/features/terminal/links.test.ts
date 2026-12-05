import "../../test/dom.testing.ts";
import { describe, expect, test } from "bun:test";
import type { ClientPlatform } from "../../../shared/platform.ts";
import { type ClickLike, linkHinter, linkToOpen } from "./links.ts";

const click = (mods: Partial<ClickLike> = {}): ClickLike => ({
  metaKey: false,
  ctrlKey: false,
  ...mods,
});

const url = "https://github.com/polaris/pull/12";

describe("linkToOpen", () => {
  test.each<[string, ClickLike, ClientPlatform, string | null]>([
    ["⌘-click opens on macOS", click({ metaKey: true }), "darwin", url],
    ["a plain click selects instead on macOS", click(), "darwin", null],
    ["Ctrl-click is the context menu on macOS", click({ ctrlKey: true }), "darwin", null],
    ["Ctrl-click opens on Linux", click({ ctrlKey: true }), "linux", url],
    ["Ctrl-click opens on Windows", click({ ctrlKey: true }), "win32", url],
    ["a plain click selects instead on Windows", click(), "win32", null],
  ])("%s", (_case, event, platform, opened) => {
    expect(linkToOpen(event, url, platform)).toBe(opened);
  });

  test.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "vscode://file/tmp/x",
    "ssh://host",
    "https://user:pass@example.com",
  ])("%s never opens", (text) => {
    expect(linkToOpen(click({ metaKey: true }), text, "darwin")).toBeNull();
  });
});

describe("the link hint (ENG-1159)", () => {
  const shown = () => document.querySelector('[data-testid="terminal-link-hint"]')?.textContent;
  const at = new MouseEvent("mousemove", { clientX: 40, clientY: 60 });

  test.each<[ClientPlatform, string]>([
    ["darwin", "⌘-click to open"],
    ["linux", "Ctrl-click to open"],
  ])(
    "over a web link on %s it names the click that opens it, until the pointer leaves",
    (os, words) => {
      const hint = linkHinter(() => os).of("t1");

      hint.hover(at, url);
      expect(shown()).toBe(words);
      hint.leave();
      expect(shown()).toBeUndefined();
    }
  );

  test("a link that never opens gets no hint, and moving to another leaves one hint", () => {
    const hint = linkHinter(() => "darwin").of("t1");

    hint.hover(at, "file:///etc/passwd");
    expect(shown()).toBeUndefined();
    hint.hover(at, url);
    hint.hover(at, url);
    expect(document.querySelectorAll('[data-testid="terminal-link-hint"]').length).toBe(1);
    hint.leave();
  });

  test("a terminal leaving the screen takes its hint along, and only its own", () => {
    const hints = linkHinter(() => "darwin");

    hints.of("t1").hover(at, url);
    hints.clear("t2");
    expect(shown()).toBe("⌘-click to open");
    hints.clear("t1");
    expect(shown()).toBeUndefined();
  });
});
