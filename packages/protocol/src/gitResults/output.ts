/**
 * What git and gh print when a step succeeds, read from a command's combined output. Each
 * shape is the tool's own: lines that merely mention a SHA or a URL don't match.
 */

/** `[main 1a2b3c4] Subject`, `[main (root-commit) 1a2b3c4] …`, `[detached HEAD 1a2b3c4] …`. */
const COMMIT_HEADER = /^\[[^\]\n]*? ([0-9a-f]{7,64})\] \S/gm;

/**
 * A ref line of `git push`: a flag, a summary (`[new branch]`, `1a2b3c4..5d6e7f8`), then
 * `src -> dst`. Flags ` `, `+` and `*` pushed; `!` was rejected, `=` was already there.
 */
const REF_LINE =
  /^ ([ +*!=-]) (\[[a-z ]+\]|[0-9a-f]{7,64}\.{2,3}[0-9a-f]{7,64}) +(\S+) -> (\S+)(?: \(.*\))?$/;

const PUSHED_FLAGS = new Set([" ", "+", "*"]);

/** gh's PR URL alone on its line: `https://<host>/<owner>/<repo>/pull/<n>`. */
const PR_URL = /^(https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/(\d+))\s*$/;

/** gh prints an existing PR's URL after this line, and exits 1. */
const ALREADY_EXISTS = /already exists:?\s*$/;

/** The short SHA of each commit `git commit` made, in order. */
export const commitShas = (output: string): ReadonlyArray<string> =>
  Array.from(output.matchAll(COMMIT_HEADER), (match) => match[1] ?? "").filter((sha) => sha !== "");

/** One `git push`'s result: the branches it updated; none when it was rejected or up to date. */
export interface PushResult {
  readonly branches: ReadonlyArray<string>;
}

const branchOf = (summary: string, dst: string): string | null => {
  if (summary === "[new tag]" || dst.startsWith("refs/tags/")) return null;

  return dst.replace(/^refs\/heads\//, "");
};

const pushedBranch = (line: string): string | null => {
  const match = REF_LINE.exec(line);

  if (match === null || !PUSHED_FLAGS.has(match[1] ?? "")) return null;

  return branchOf(match[2] ?? "", match[4] ?? "");
};

/**
 * Each push's result, in order: a `To <remote>` line or `Everything up-to-date` starts one,
 * and ref lines with no `To` before them (output cut by `| tail`) start one too.
 */
export const pushResults = (output: string): ReadonlyArray<PushResult> => {
  const results: Array<{ branches: Array<string> }> = [];
  let current: { branches: Array<string> } | null = null;

  for (const line of output.split("\n")) {
    const header = line.startsWith("To ") || line.trim() === "Everything up-to-date";

    if (header || (current === null && REF_LINE.test(line))) {
      current = { branches: [] };
      results.push(current);
    }

    const branch = pushedBranch(line);

    if (branch !== null && current !== null && !current.branches.includes(branch))
      current.branches.push(branch);
  }

  return results;
};

/** A PR that `gh pr create` opened. */
export interface OpenedPr {
  readonly url: string;
  readonly number: number;
}

/** Each PR gh opened, in order; the URL of one that already existed isn't one. */
export const openedPrs = (output: string): ReadonlyArray<OpenedPr> => {
  const opened: Array<OpenedPr> = [];
  let previous = "";

  for (const line of output.split("\n")) {
    const match = PR_URL.exec(line);

    if (match !== null && !ALREADY_EXISTS.test(previous))
      opened.push({ url: match[1] ?? "", number: Number(match[2]) });

    if (line.trim() !== "") previous = line;
  }

  return opened;
};
