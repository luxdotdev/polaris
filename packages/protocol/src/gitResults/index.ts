/**
 * The result summary of a shell tool call that ran git: what it committed, pushed and opened,
 * read from the command and its output alone (no network, no GitHub API). Every Client can use it.
 */
import {
  commitAt,
  endsOutput,
  prAt,
  pushBlocks,
  type PushBlock,
  type Repository,
  repositoryOf,
  sameRepository,
} from "./output.ts";
import { type GitStep, gitFlow, type Link } from "./steps.ts";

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
  /** How many pushes print a report, so each `To` block can be matched to exactly one. */
  readonly loudPushes: number;
}

/** No evidence: a step whose output we'd see failed; one piped elsewhere is unknown. */
const missing = (piped: boolean, cursor: number): Outcome => ({
  result: null,
  status: piped ? "unknown" : "failed",
  cursor,
});

const unknown = (cursor: number): Outcome => ({ result: null, status: "unknown", cursor });

const printers = (links: ReadonlyArray<Link>) =>
  links.filter((link) => link.prints && link.joint !== "pipe");

const commitOutcome = (context: Context, cursor: number, piped: boolean): Outcome => {
  const found = commitAt(context.lines, cursor);

  if (found === null) return missing(piped, cursor);

  return { result: { kind: "committed", sha: found.sha }, status: "ok", cursor: found.end };
};

/**
 * A push's report is its own when every report has a `To` line and there's one per push, when
 * the push is the only command that prints, or when it prints last and its report ends the
 * output (`git push | tail -1`). Otherwise it's left out.
 */
const pushOutcome = (
  context: Context,
  step: Extract<GitStep, { kind: "push" }>,
  index: number,
  { cursor, piped }: { cursor: number; piped: boolean }
): Outcome => {
  const block = context.blocks.find((candidate) => candidate.start >= cursor);

  if (block === undefined) return missing(piped, cursor);

  const headed = context.blocks.every((candidate) => candidate.target !== null);
  const counted = headed && context.blocks.length === context.loudPushes;
  const own = printers(context.links);
  const alone = own.every((link) => link === context.links[index]);
  const last = own.at(-1) === context.links[index] && endsOutput(context.lines, block.end);

  if (!counted && !alone && !last) return unknown(cursor);

  const remote = step.remote === "origin" ? null : step.remote;

  const result: GitResult | null =
    block.branches.length === 0 ? null : { kind: "pushed", branches: block.branches, remote };

  return { result, status: block.rejected ? "failed" : "ok", cursor: block.end };
};

/** Every repository the tool call names: `--repo`, and each push's `To` target. */
const namedRepositories = (context: Context, repo: string | null) => {
  const pushed = context.blocks.flatMap((block) => {
    const repository = block.target === null ? null : repositoryOf(block.target);

    return repository === null ? [] : [repository];
  });

  const flagged = repo === null ? null : repositoryOf(repo);

  return { pushed, flagged };
};

const corroborated = (
  context: Context,
  repo: string | null,
  pr: Repository,
  header: Repository | null
) => {
  const { pushed, flagged } = namedRepositories(context, repo);

  return (
    (header === null || sameRepository(header, pr, true)) &&
    (flagged === null || sameRepository(flagged, pr, true)) &&
    pushed.every((repository) => sameRepository(repository, pr, false))
  );
};

/**
 * A PR URL is gh's when gh's own header line comes right before it, or when gh is the last
 * command that prints and the URL ends the output; and every repository the call names agrees.
 */
const prOutcome = (
  context: Context,
  step: Extract<GitStep, { kind: "pr" }>,
  index: number,
  { cursor, piped }: { cursor: number; piped: boolean }
): Outcome => {
  const found = prAt(context.lines, cursor);

  if (found === null) return missing(piped, cursor);

  const lastPrinter = printers(context.links).at(-1) === context.links[index];
  const own = found.header !== null || (lastPrinter && found.last);

  if (!own || !corroborated(context, step.repo, found.repository, found.header))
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

  if ("quiet" in step && step.quiet) return unknown(cursor);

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
    loudPushes: links.filter((link) => link.step?.kind === "push" && !link.step.quiet).length,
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
