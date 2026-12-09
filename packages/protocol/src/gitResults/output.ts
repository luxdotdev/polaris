/**
 * What git and gh print when a step succeeds, read line by line from a command's combined
 * output. Each shape is the tool's own: lines that merely mention a SHA or a URL don't match.
 */

/** `[main 1a2b3c4] Subject`, `[main (root-commit) 1a2b3c4] …`, `[detached HEAD 1a2b3c4] …`. */
const COMMIT_HEADER = /^\[[^\]\n]*? ([0-9a-f]{7,64})\] \S/;

/**
 * A ref line of `git push`: a flag, a summary (`[new branch]`, `1a2b3c4..5d6e7f8`), then
 * `src -> dst`. Flags ` `, `+` and `*` pushed; `!` was rejected, `=` was already there.
 */
const REF_LINE =
  /^ ([ +*!=-]) (\[[a-z ]+\]|[0-9a-f]{7,64}\.{2,3}[0-9a-f]{7,64}) +(\S+) -> (\S+)(?: \(.*\))?$/;

const PUSHED_FLAGS = new Set([" ", "+", "*"]);

/** `To github.com:acme/api.git`, `To https://ghe.example/acme/api.git`, `To /srv/api.git`. */
const PUSH_TARGET = /^To (\S+)$/;

/** gh's PR URL alone on its line: `https://<host>/<owner>/<repo>/pull/<n>`. */
const PR_URL = /^(https:\/\/([^\s/]+)\/([^\s/]+)\/([^\s/]+)\/pull\/(\d+))\s*$/;

/** gh's own line before the URL: `Creating [draft ]pull request for <head> into <base> in <repo>`. */
const PR_HEADER = /^Creating (?:draft )?pull request for \S+ into \S+ in (\S+)\s*$/;

/** Lines a Harness prints between gh's header and its URL: blanks and Antigravity's progress. */
const PR_FILLER = /^(Working\.\.\.)?\s*$/;

/** gh prints an existing PR's URL after this line, and exits 1. */
const ALREADY_EXISTS = /already exists:?\s*$/;

/** What a Harness appends after a command's own output. */
const TRAILER = /^(Shell cwd was reset to .*|\[exited with code \d+\])?\s*$/;

/** True when nothing but a Harness's trailer follows line `end`. */
export const endsOutput = (lines: ReadonlyArray<string>, end: number) =>
  lines.slice(end).every((line) => TRAILER.test(line));

/** A repository as a URL, a remote or gh names it; any part may be unknown. */
export interface Repository {
  readonly host: string | null;
  readonly owner: string | null;
  readonly name: string;
}

/** `github.com:acme/api.git`, `ssh://git@host/acme/api`, `https://host/acme/api.git`, `acme/api`. */
export const repositoryOf = (location: string): Repository | null => {
  const match =
    /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?(?:([^/:\s]+\.[^/:\s]+|localhost)(?::\d+)?[:/])?(?:([^/\s]+)\/)?([^/\s]+?)(?:\.git)?\/?$/.exec(
      location
    );

  if (match === null || location.startsWith("/") || location.startsWith(".")) return null;

  return { host: match[1] ?? null, owner: match[2] ?? null, name: match[3] ?? "" };
};

/** The same repository, every part known on both sides: host, owner and name, ignoring case. */
export const identicalRepository = (a: Repository, b: Repository): boolean =>
  [a.host, a.owner, a.name].every(
    (part, i) =>
      part !== null && part.toLowerCase() === ([b.host, b.owner, b.name][i] ?? "").toLowerCase()
  );

/** Two names for the same repository: every part both know agrees, ignoring case. */
export const sameRepository = (a: Repository, b: Repository, owners: boolean): boolean => {
  const same = (x: string | null, y: string | null) =>
    x === null || y === null || x.toLowerCase() === y.toLowerCase();

  return same(a.host, b.host) && same(a.name, b.name) && (!owners || same(a.owner, b.owner));
};

/** Where a piece of evidence sits: lines `start` up to `end`. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** The first commit header at or after line `from`. */
export const commitAt = (lines: ReadonlyArray<string>, from: number) => {
  for (let i = from; i < lines.length; i += 1) {
    const sha = COMMIT_HEADER.exec(lines[i] ?? "")?.[1];

    if (sha !== undefined) return { sha, start: i, end: i + 1 };
  }

  return null;
};

/** One `git push`'s report: the branches it updated, and whether a ref was rejected. */
export interface PushBlock extends Span {
  /** The `To` line's target; null when the output was cut before it. */
  readonly target: string | null;
  readonly branches: ReadonlyArray<string>;
  readonly rejected: boolean;
}

const branchOf = (summary: string, dst: string): string | null => {
  if (summary === "[new tag]" || dst.startsWith("refs/tags/")) return null;

  return dst.replace(/^refs\/heads\//, "");
};

/** The ref lines that run from line `from`, read into a block. */
const refsFrom = (lines: ReadonlyArray<string>, from: number, target: string | null): PushBlock => {
  const branches: Array<string> = [];
  let rejected = false;
  let end = from;

  for (let match = REF_LINE.exec(lines[end] ?? ""); match !== null;) {
    const branch = branchOf(match[2] ?? "", match[4] ?? "");

    if (match[1] === "!") rejected = true;
    else if (PUSHED_FLAGS.has(match[1] ?? "") && branch !== null && !branches.includes(branch))
      branches.push(branch);

    end += 1;
    match = REF_LINE.exec(lines[end] ?? "");
  }

  return { start: from, end, target, branches, rejected };
};

/**
 * Every push report in the output, in order: a `To` line and the ref lines right after it,
 * `Everything up-to-date`, or ref lines with no `To` before them (cut by `| tail`).
 */
export const pushBlocks = (lines: ReadonlyArray<string>): ReadonlyArray<PushBlock> => {
  const blocks: Array<PushBlock> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const target = PUSH_TARGET.exec(line)?.[1];

    if (line.trim() === "Everything up-to-date")
      blocks.push({ start: i, end: i + 1, target: "", branches: [], rejected: false });
    else if (target !== undefined && REF_LINE.test(lines[i + 1] ?? "")) {
      const block = refsFrom(lines, i + 1, target);
      blocks.push({ ...block, start: i });
      i = block.end - 1;
    } else if (REF_LINE.test(line)) {
      const block = refsFrom(lines, i, null);
      blocks.push(block);
      i = block.end - 1;
    }
  }

  return blocks;
};

/** A PR URL gh printed, with the repository gh's own header line named, if it's there. */
export interface PrLine extends Span {
  readonly url: string;
  readonly number: number;
  readonly repository: Repository;
  /** gh's `Creating pull request … in <repo>` line just before the URL, and where it is. */
  readonly header: { readonly repository: Repository; readonly line: number } | null;
  /** True when nothing but a Harness's trailer follows the URL. */
  readonly last: boolean;
}

const headerBefore = (lines: ReadonlyArray<string>, index: number): PrLine["header"] => {
  for (let i = index - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    const repo = PR_HEADER.exec(line)?.[1];
    const repository = repo === undefined ? null : repositoryOf(repo);

    if (repository !== null) return { repository, line: i };

    if (repo !== undefined) return null;

    if (!PR_FILLER.test(line)) return null;
  }

  return null;
};

const previousLine = (lines: ReadonlyArray<string>, index: number) =>
  lines.slice(0, index).findLast((line) => line.trim() !== "") ?? "";

/** How many lines of the output are a PR URL alone on its line. */
export const prUrlCount = (lines: ReadonlyArray<string>) =>
  lines.filter((line) => PR_URL.test(line)).length;

/** The first PR URL at or after line `from` that gh didn't print for a PR that already existed. */
export const prAt = (lines: ReadonlyArray<string>, from: number): PrLine | null => {
  for (let i = from; i < lines.length; i += 1) {
    const match = PR_URL.exec(lines[i] ?? "");

    if (match !== null && !ALREADY_EXISTS.test(previousLine(lines, i)))
      return {
        start: i,
        end: i + 1,
        url: match[1] ?? "",
        number: Number(match[5]),
        repository: { host: match[2] ?? null, owner: match[3] ?? null, name: match[4] ?? "" },
        header: headerBefore(lines, i),
        last: endsOutput(lines, i + 1),
      };
  }

  return null;
};
