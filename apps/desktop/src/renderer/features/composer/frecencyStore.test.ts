import { expect, test } from "bun:test";
import { boundScopes, MAX_SCOPES, scopeKey } from "./frecencyStore.ts";

test("a table per Host, Workspace and Harness; the least recently used go past the bound", () => {
  const scope = { hostKey: "local", workspaceId: "w1", harness: "claude" };

  const keys = [scope, { ...scope, hostKey: "pi" }, { ...scope, workspaceId: "w2" }].concat({
    ...scope,
    harness: "codex",
  });

  expect(new Set(keys.map(scopeKey)).size).toBe(4);

  const stored = Object.fromEntries(
    Array.from({ length: MAX_SCOPES + 3 }, (_, i) => [`s${i}`, { usedAt: i, table: {} }])
  );

  const kept = boundScopes(stored);

  expect(Object.keys(kept)).toHaveLength(MAX_SCOPES);
  expect(kept).not.toHaveProperty("s0");
  expect(kept).toHaveProperty(`s${MAX_SCOPES + 2}`);
});
