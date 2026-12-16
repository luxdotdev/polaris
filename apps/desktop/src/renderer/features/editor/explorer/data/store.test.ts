import "../../../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { explorerOf, patchExplorer, resetExplorers, toggleFolder } from "./store.ts";

const KEY = "store-host\u0000w";

afterEach(resetExplorers);

test("the remembered view and folders come back for a Workspace, until the explorers are reset", () => {
  patchExplorer(KEY, () => ({ view: "changes" }));
  toggleFolder(KEY, "/code/repo/src", true);

  // What was chosen is saved for the next launch.
  expect(window.localStorage.getItem("polaris.explorer.v1")).toContain("/code/repo/src");

  resetExplorers();

  // What one test chose never leaks into the next one's first render.
  expect(explorerOf(KEY).view).toBe("files");
  expect(explorerOf(KEY).expanded.size).toBe(0);
});
