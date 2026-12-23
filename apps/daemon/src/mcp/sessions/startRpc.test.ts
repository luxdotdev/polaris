import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { deepestWorkspace } from "./startRpc.ts";

test("user CLI cwd selects the deepest containing Workspace with path-segment boundaries", () => {
  const root = join(process.cwd(), "fixture");
  const outer = { path: root, id: "outer" };
  const inner = { path: join(root, "app"), id: "inner" };
  expect(deepestWorkspace([inner, outer], join(root, "app", "src"))?.id).toBe("inner");
  expect(deepestWorkspace([inner, outer], join(root, "application"))?.id).toBe("outer");
  expect(deepestWorkspace([inner, outer], join(root, "..", "elsewhere"))).toBeUndefined();
});

test("user CLI cwd matches a Workspace registered through a symlinked path", () => {
  const root = newTempDir("start-rpc-");

  try {
    const real = join(root, "real");
    const link = join(root, "link");
    mkdirSync(join(real, "src"), { recursive: true });
    symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
    expect(deepestWorkspace([{ path: link, id: "linked" }], join(real, "src"))?.id).toBe("linked");
  } finally {
    removeTempDir(root);
  }
});
