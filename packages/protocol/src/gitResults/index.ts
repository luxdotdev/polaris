/**
 * The result summary of a shell tool call that ran git: what it committed, pushed and opened,
 * read from the command and its output alone (no network, no GitHub API). Every Client can use it.
 */
import {
  commitAt,
  endsOutput,
  prAt,
  type PrLine,
  prUrlCount,
  pushBlocks,
  type PushBlock,
  type Repository,
  identicalRepository,
  repositoryOf,
  sameRepository,
} from "./output.ts";
import { type GitStep, gitFlow, type Link } from "./steps.ts";

export { shellScript } from "./steps.ts";

export type GitResult =
  | { readonly kind: "committed"; readonly sha: string }
  /** `remote`: null for origin, or when the command didn't name one. */
  | {
      readonly kind: "pushed";
      readonly branches: ReadonlyArray<string>;
      readonly remote: string | null;
    }
  /** `title`: null when the command doesn't give it. */
  | {
      readonly kind: "opened";
      readonly title: string | null;
      readonly number: number;
      readonly url: string;
    };

const MENTIONS = /\b(git|gh)\b/;

/**
 * What one step's evidence says: `ok` and `failed` are known; `unknown` when its output can't be
 * told apart (quiet, piped, or not attributable), which neither shows it nor stops the chain.
 */
type Status = "ok" | "failed" | "unknown";

interface Outcome {
  readonly result: GitResult | null;
  readonly status: Status;
  /** The line after this step's evidence; later steps read from here. */
  readonly cursor: number;
}

/** The whole tool call's output and commands, as every step reads them. */
interface Context {
  readonly lines: ReadonlyArray<string>;
  readonly links: ReadonlyArray<Link>;
  readonly blocks: ReadonlyArray<PushBlock>;
  /** How many push steps the call has, printing or not. */
  readonly pushes: number;
}

/** No evidence: a step whose output we'd see failed; one piped elsewhere is unknown. */
const missing = (piped: boolean, cursor: number): Outcome => ({
  result: null,
  status: piped ? "unknown" : "failed",
  cursor,
});

const unknown = (cursor: number): Outcome => ({ result: null, status: "unknown", cursor });

/** Commands that print, counting a pipe stage unless it only passes its input through. */
const printers = (links: ReadonlyArray<Link>) =>
  links.filter((link) => link.prints && !(link.joint === "pipe" && link.passThrough));

const commitOutcome = (context: Context, cursor: number, piped: boolean): Outcome => {
  const found = commitAt(context.lines, cursor);

  if (found === null) return missing(piped, cursor);

  return { result: { kind: "committed", sha: found.sha }, status: "ok", cursor: found.end };
};

/** A push named by its location (`git push git@host:o/r.git main`) that its `To` line repeats. */
const namesTarget = (remote: string | null, target: string | null) => {
  const named = remote === null ? null : repositoryOf(remote);
  const reported = target === null ? null : repositoryOf(target);

  return named !== null && reported !== null && identicalRepository(named, reported);
};

/**
 * With one push in the call, its report is its own when it's the only report and has a `To`
 * line, when the push is the only command that prints, or when it prints last and its report
 * ends the output (`git push | tail -1`). With several, only a `To` line naming the step's own
 * remote says whose report it is; otherwise each is left out.
 */
const attributable = (
  context: Context,
  step: Extract<GitStep, { kind: "push" }>,
  index: number,
  block: PushBlock
): boolean => {
  if (context.pushes > 1) return namesTarget(step.remote, block.target);

  const counted = context.blocks.length === 1 && block.target !== null;
  const own = printers(context.links);
  const alone = own.every((link) => link === context.links[index]);
  const last = own.at(-1) === context.links[index] && endsOutput(context.lines, block.end);

  return counted || alone || last;
};

/** The push step's outcome from the next report after `cursor`, when that report is its own. */
const pushOutcome = (
  context: Context,
  step: Extract<GitStep, { kind: "push" }>,
  index: number,
  { cursor, piped }: { cursor: number; piped: boolean }
): Outcome => {
  const block = context.blocks.find((candidate) => candidate.start >= cursor);

  if (block === undefined) return missing(piped, cursor);

  if (!attributable(context, step, index, block)) return unknown(cursor);

  const remote = step.remote === "origin" ? null : step.remote;

  const result: GitResult | null =
    block.branches.length === 0 ? null : { kind: "pushed", branches: block.branches, remote };

  return { result, status: block.rejected ? "failed" : "ok", cursor: block.end };
};

/** GitHub's own host, for `--repo owner/name`. */
const DEFAULT_HOST = "github.com";

/**
 * The repositories the call names apart from gh's output, each in full: `--repo`, and each
 * push's `To` target with its host and owner.
 */
const independentRepositories = (context: Context, repo: string | null) => {
  const flagged = repo === null ? null : repositoryOf(repo);
  const named = flagged === null ? [] : [{ ...flagged, host: flagged.host ?? DEFAULT_HOST }];

  const pushed = context.blocks.flatMap((block) => {
    const repository = block.target === null ? null : repositoryOf(block.target);

    return repository === null || repository.owner === null ? [] : [repository];
  });

  return [...named, ...pushed];
};

/** The printers in the call other than the step at `index`. */
const otherPrinters = (context: Context, index: number) =>
  printers(context.links).filter((link) => link !== context.links[index]);

/**
 * gh's own header names the repository when it sits right before the URL; its host is the
 * URL's unless the header names one.
 */
const ghHeaderRepository = (found: PrLine, cursor: number) => {
  const header = found.header;

  if (header === null || header.line < cursor) return [];

  return [{ ...header.repository, host: header.repository.host ?? found.repository.host }];
};

/** What gh alone printing says about its PR: its header, and that its only URL is the PR. */
interface GhAlone {
  readonly header: ReadonlyArray<Repository>;
  readonly bare: boolean;
}

/** The PR's host and owner/name match every source the call names, and something does. */
const corroborated = (context: Context, repo: string | null, found: PrLine, gh: GhAlone) => {
  const sources = [...independentRepositories(context, repo), ...gh.header];
  const header = found.header?.repository ?? null;

  return (
    (sources.length > 0 || gh.bare) &&
    sources.every((source) => identicalRepository(source, found.repository)) &&
    (header === null || sameRepository(header, found.repository, true))
  );
};

/**
 * gh's output is its own when gh is the only command that prints, or when gh's header line
 * comes right before the URL and every other command that prints is a git step we read.
 */
const ownedByGh = (context: Context, index: number, found: PrLine, cursor: number) => {
  const others = otherPrinters(context, index);

  if (others.length === 0) return true;

  return (
    found.header !== null &&
    found.header.line >= cursor &&
    others.every((link) => link.step !== null)
  );
};

/**
 * A PR shows only when its URL is the output's only one, is gh's own, and its host and owner/name
 * are corroborated by `--repo`, a push's `To` target or, when gh alone prints, gh itself.
 */
const prOutcome = (
  context: Context,
  step: Extract<GitStep, { kind: "pr" }>,
  index: number,
  { cursor, piped }: { cursor: number; piped: boolean }
): Outcome => {
  const found = prAt(context.lines, cursor);

  if (found === null) return missing(piped, cursor);

  if (prUrlCount(context.lines) > 1) return unknown(cursor);

  const alone = otherPrinters(context, index).length === 0;
  const gh: GhAlone = { header: alone ? ghHeaderRepository(found, cursor) : [], bare: alone };

  if (!ownedByGh(context, index, found, cursor) || !corroborated(context, step.repo, found, gh))
    return unknown(cursor);

  const result: GitResult = {
    kind: "opened",
    title: step.title,
    number: found.number,
    url: found.url,
  };

  return { result, status: "ok", cursor: found.end };
};

const outcomeOf = (context: Context, index: number, cursor: number): Outcome => {
  const link = context.links[index];
  const step = link?.step ?? null;
  const at = { cursor, piped: context.links[index + 1]?.joint === "pipe" };

  if (step === null) return { result: null, status: "ok", cursor };

  if (link?.prints === false) return unknown(cursor);

  switch (step.kind) {
    case "commit":
      return commitOutcome(context, cursor, at.piped);
    case "push":
      return pushOutcome(context, step, index, at);
    case "pr":
      return prOutcome(context, step, index, at);
  }
};

/** Whether a command runs, given how it joins the last and how the last one went. */
const runs = (link: Link, previous: { ran: boolean; failed: boolean }) => {
  if (link.joint === "and") return !previous.failed;

  if (link.joint === "or") return previous.failed;

  return link.joint === "pipe" ? previous.ran : true;
};

/**
 * What the git steps of `command` did, in the order they ran. Each step reads its evidence after
 * the last step's; a step shows only when its own output says it succeeded, and a step that
 * failed stops the `&&` chain after it.
 */
export const gitResults = (command: string, output: string): ReadonlyArray<GitResult> => {
  if (!MENTIONS.test(command)) return [];
  const links = gitFlow(command);

  if (!links.some((link) => link.step !== null)) return [];

  const lines = output.split("\n");

  const context: Context = {
    lines,
    links,
    blocks: pushBlocks(lines),
    pushes: links.filter((link) => link.step?.kind === "push").length,
  };

  const results: Array<GitResult> = [];
  let cursor = 0;
  let previous = { ran: true, failed: false };

  for (const [index, link] of links.entries()) {
    if (!runs(link, previous)) {
      previous = { ran: false, failed: previous.failed };
      continue;
    }

    const outcome = outcomeOf(context, index, cursor);
    const piped = links[index + 1]?.joint === "pipe";

    if (outcome.result !== null) results.push(outcome.result);
    cursor = outcome.cursor;
    previous = { ran: true, failed: outcome.status === "failed" && !piped };
  }

  return results;
};
