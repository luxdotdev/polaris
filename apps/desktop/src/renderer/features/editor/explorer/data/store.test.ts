import "../../../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { explorerOf, patchExplorer, resetExplorers, toggleFolder } from "./store.ts";

const KEY = "store-host\u0000w";

afterEach(resetExplorers);

const STORED = "polaris.explorer.v1";

test("the view and folders chosen for a Workspace are saved, and come back at the next launch", () => {
  patchExplorer(KEY, () => ({ view: "changes" }));
  toggleFolder(KEY, "/code/repo/src", true);
  const saved = localStorage.getItem(STORED) ?? "";

  resetExplorers();
  expect(explorerOf(KEY).view).toBe("files");

  resetExplorers();
  localStorage.setItem(STORED, saved);
  expect(explorerOf(KEY).view).toBe("changes");
  expect([...explorerOf(KEY).expanded]).toEqual(["/code/repo/src"]);
});
