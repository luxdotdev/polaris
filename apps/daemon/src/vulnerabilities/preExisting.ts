/** Check whether a Sweep can establish attribution to the review base (ADR 0129). */
import { isAbsolute } from "node:path";
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect } from "effect";
import { gitTextEffect } from "../git/git.ts";

type Locations = Vulnerability["locations"];

const LIMITS = { timeoutMs: 3_000, maxOutputBytes: 8 * 1024 * 1024 };

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

const BLOB = /^100(?:644|755) blob [0-9a-f]+\t/;

const codePath = (path: string) =>
  !isAbsolute(path) &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const readGit = (cwd: string, args: ReadonlyArray<string>) =>
  gitTextEffect(cwd, ["--no-replace-objects", ...args], LIMITS).pipe(
    Effect.orElseSucceed(() => null)
  );

const treeDiff = ["diff", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];

/** A changed caller may make an unchanged location relevant. Inspect the whole checkout. */
const atBase = Effect.fnUntraced(function* (cwd: string, base: string) {
  if ((yield* readGit(cwd, [...treeDiff, base, "HEAD", "--"])) === null) return false;

  const [history, index] = yield* Effect.all(
    [
      readGit(cwd, ["merge-base", "--is-ancestor", base, "HEAD"]),
      readGit(cwd, ["ls-files", "-v", "-z"]),
    ],
    { concurrency: 2 }
  );

  if (history === null || index === null) return false;

  // Lowercase and skip-worktree entries can hide local changes from Git's status.
  if (!index.split("\0").every((row) => row === "" || row.startsWith("H "))) return false;

  return (
    (yield* readGit(cwd, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=normal",
      "--ignored=matching",
      "--ignore-submodules=none",
    ])) === ""
  );
});

const lastLine = (blob: string) => {
  if (blob === "" || blob.includes("\0")) return 0;
  let lines = 1;

  for (let i = blob.indexOf("\n"); i >= 0; i = blob.indexOf("\n", i + 1)) lines += 1;

  return lines;
};

/** Unknown or dirty checkouts and unverified locations never earn the label. */
export const unchangedCode = Effect.fnUntraced(function* (
  cwd: string,
  base: string | undefined,
  locations: Locations
) {
  if (base === undefined || !COMMIT.test(base)) return undefined;

  const code = locations.filter(VulnerabilityLocation.guards.Code);
  const paths = new Set(code.map(({ path }) => path).filter(codePath));

  if (paths.size === 0 || !(yield* atBase(cwd, base))) return undefined;
  const tree = yield* readGit(cwd, ["ls-tree", "-rz", base]);

  if (tree === null) return undefined;

  const entries = tree.split("\0").filter((row) => row !== "");

  // A symlink or submodule may refer to content Git did not verify here.
  if (!entries.every((row) => BLOB.test(row))) return undefined;
  const tracked = new Set(entries.map((row) => row.replace(BLOB, "")));

  const lineCounts = new Map(
    yield* Effect.forEach(
      new Set(
        code.flatMap(({ path, lines }) =>
          lines != null && paths.has(path) && tracked.has(path) ? [path] : []
        )
      ),
      (path) =>
        readGit(cwd, ["show", `${base}:${path}`]).pipe(
          Effect.map((blob) => [path, blob === null ? 0 : lastLine(blob)] as const)
        ),
      { concurrency: 2 }
    )
  );

  return (locations: Locations) =>
    locations.length > 0 &&
    locations.every((location) => {
      if (!VulnerabilityLocation.guards.Code(location)) return false;
      const { path, lines } = location;

      return (
        paths.has(path) &&
        tracked.has(path) &&
        (lines === null ||
          (lines.start >= 1 &&
            lines.end >= lines.start &&
            lines.end <= (lineCounts.get(path) ?? 0)))
      );
    });
});
