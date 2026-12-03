import { describe, expect, test } from "bun:test";
import type { ClientPlatform } from "../../../shared/platform.ts";
import { type ClickLike, linkToOpen } from "./links.ts";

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
