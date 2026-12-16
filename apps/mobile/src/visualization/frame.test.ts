import { describe, expect, test } from "bun:test";
import { frameThemeSync } from "./frame.ts";

describe("the frame's theme", () => {
  test("a System flip while the document loads is replayed when it finishes", () => {
    const sync = frameThemeSync("midnight");

    sync.changed("light");

    expect(sync.loaded("light")).toBe("light");
  });

  test("a flip and back while the document loads still ends on the app's theme", () => {
    const sync = frameThemeSync("midnight");

    // Light may land on the bootstrap before load-end; only a final send restores Midnight.
    expect([sync.changed("light"), sync.changed("midnight"), sync.loaded("midnight")]).toEqual([
      "light",
      "midnight",
      "midnight",
    ]);
    expect(sync.changed("midnight")).toBeNull();
  });

  test("a document built with an older theme is brought up to date on load", () => {
    const replaced = frameThemeSync("midnight");

    expect(replaced.loaded("moonlit")).toBe("moonlit");
  });

  test("nothing is sent when the frame already shows the app's theme", () => {
    const sync = frameThemeSync("light");

    expect(sync.loaded("light")).toBeNull();
    expect(sync.changed("light")).toBeNull();
    expect(sync.changed("midnight")).toBe("midnight");
    expect(sync.changed("midnight")).toBeNull();
  });

  test("a reload shows the embedded theme again, so the current one is replayed", () => {
    const sync = frameThemeSync("midnight");

    sync.loaded("midnight");
    sync.changed("light");
    sync.reloading();

    expect(sync.loaded("light")).toBe("light");
  });
});
