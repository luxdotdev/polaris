import { expect, test } from "bun:test";
import { presenceAt } from "./presence.ts";

const failing = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};

test.each([
  ["ENOENT", "absent"],
  ["ENOTDIR", "absent"],
  ["EACCES", "unknown"],
  ["EPERM", "unknown"],
  ["EIO", "unknown"],
  ["ESTALE", "unknown"],
  ["ETIMEDOUT", "unknown"],
] as const)("a worktree whose look fails with %s is %s (ENG-1845)", (code, presence) => {
  expect(presenceAt("/worktree", failing(code))).toBe(presence);
});
