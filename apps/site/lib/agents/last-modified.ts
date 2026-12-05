/** When a file last changed, from git; undefined in a shallow clone, where the dates would be wrong. */
import { execFileSync } from "node:child_process";

function git(args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

let complete: boolean | undefined;

export function lastModified(path: string): Date | undefined {
  complete ??= git(["rev-parse", "--is-shallow-repository"]) === "false";

  if (!complete) return undefined;
  const date = git(["log", "-1", "--format=%cI", "--", path]);

  return date ? new Date(date) : undefined;
}
