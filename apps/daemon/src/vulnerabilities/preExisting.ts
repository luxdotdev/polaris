/** Compare code at a Sweep's locations against the checkout's baseline (ADR 0129). */
import { isAbsolute } from "node:path";
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect } from "effect";
import { gitTextEffect } from "../git/git.ts";

type Locations = Vulnerability["locations"];

const LIMITS = { timeoutMs: 3_000, maxOutputBytes: 8 * 1024 * 1024 };

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

const BLOB = /^100(?:644|755) blob [0-9a-f]+\t/;

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;

const codePath = (path: string) =>
  !isAbsolute(path) &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const readGit = (cwd: string, args: ReadonlyArray<string>) =>
  gitTextEffect(cwd, args, LIMITS).pipe(Effect.orElseSucceed(() => null));

/** Deletions touching the reported range (or its edge) count as changes too. */
const editsOf = (patch: string | null) => {
  if (patch === null || /^(?:old mode|new mode|deleted file mode|new file mode) /m.test(patch))
    return [];

  return [...patch.matchAll(HUNK)].map((hunk) => {
    const start = Number(hunk[1]);
    const size = Number(hunk[2] ?? 1);

    return size === 0 ? { start, end: start + 1 } : { start, end: start + size - 1 };
  });
};

/** Unknown baselines or locations never earn the label, including when a bounded read fails. */
export const unchangedCode = Effect.fnUntraced(function* (
  cwd: string,
  baseline: string | undefined,
  locations: Locations,
  inspectLines: boolean
) {
  const code = locations.filter(VulnerabilityLocation.guards.Code);

  if (code.length === 0) return undefined;

  const base =
    baseline ?? (yield* readGit(cwd, ["reflog", "--format=%H", "HEAD"]))?.split("\n").at(-1);

  if (base === undefined || !COMMIT.test(base)) return undefined;

  if ((yield* readGit(cwd, ["merge-base", "--is-ancestor", base, "HEAD"])) === null)
    return undefined;

  const [recorded, diff] = yield* Effect.all(
    [
      readGit(cwd, ["ls-tree", "-rz", base]),
      readGit(cwd, [...DIFF, "--name-only", "-z", base, "--"]),
    ],
    { concurrency: 2 }
  );

  if (diff === null || recorded === null) return undefined;

  const tracked = new Set(
    recorded
      .split("\0")
      .filter((row) => BLOB.test(row))
      .map((row) => row.replace(BLOB, ""))
  );

  const changed = new Set(diff.split("\0"));

  const paths = new Set(
    code.flatMap(({ path, lines }) =>
      inspectLines && lines !== null && codePath(path) && tracked.has(path) && changed.has(path)
        ? [path]
        : []
    )
  );

  const edits = new Map(
    yield* Effect.forEach(
      paths,
      (path) =>
        readGit(cwd, [...DIFF, "--unified=0", base, "--", `:(top,literal)${path}`]).pipe(
          Effect.map((patch) => [path, editsOf(patch)] as const)
        ),
      { concurrency: 2 }
    )
  );

  return (locations: Locations) => {
    const code = locations.filter(VulnerabilityLocation.guards.Code);

    return (
      code.length > 0 &&
      code.every(({ path, lines }) => {
        if (!codePath(path) || !tracked.has(path)) return false;

        if (!changed.has(path)) return true;

        if (lines === null || lines.end < lines.start) return false;
        const hunks = edits.get(path);

        return (
          hunks !== undefined &&
          hunks.length > 0 &&
          hunks.every((hunk) => hunk.end < lines.start || lines.end < hunk.start)
        );
      })
    );
  };
});
