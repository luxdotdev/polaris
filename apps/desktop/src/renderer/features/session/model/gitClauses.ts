/**
 * Git results as clauses of a tool run's sentence ("committed 1a2b3c4, pushed to main, opened
 * Add invoice export #123"), parsed from each finished command (`@polaris/protocol` gitResults).
 */
import { type GitResult, gitResults } from "@polaris/protocol";
import type { ItemView } from "./items.ts";

/** A run summary in parts: words, and the PR a `gh pr create` opened, the one link. */
export type SummaryPart =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "pr";
      readonly title: string | null;
      readonly number: number;
      readonly url: string;
    };

export type RunSummary = ReadonlyArray<SummaryPart>;

const NONE: ReadonlyArray<GitResult> = [];

const cache = new WeakMap<ItemView, ReadonlyArray<GitResult>>();

/** What a finished command's git steps did; none while it runs or for anything else. */
export const gitResultsOf = (item: ItemView): ReadonlyArray<GitResult> => {
  if (item.kind !== "command" || item.live || item.status === "running") return NONE;
  const hit = cache.get(item);

  if (hit !== undefined) return hit;
  const results = gitResults(item.command, item.output);
  cache.set(item, results);

  return results;
};

const text = (value: string): SummaryPart => ({ kind: "text", text: value });

const both = (values: ReadonlyArray<string>) => values.join(" and ");

/** "committed 1a2b3c4", "committed 1a2b3c4 and 5d6e7f8", "made 3 commits". */
const commitClause = (shas: ReadonlyArray<string>): string =>
  shas.length <= 2 ? `committed ${both(shas)}` : `made ${shas.length} commits`;

/** "pushed to main", "pushed to release/2.4 on upstream", "pushed to 3 branches". */
const pushClause = (branches: ReadonlyArray<string>, remote: string | null): string => {
  const where = branches.length <= 2 ? both(branches) : `${branches.length} branches`;

  return remote === null ? `pushed to ${where}` : `pushed to ${where} on ${remote}`;
};

type Pushed = Extract<GitResult, { kind: "pushed" }>;

/** Pushes to one remote read as one clause, in the order of their first push. */
const pushClauses = (pushes: ReadonlyArray<Pushed>): ReadonlyArray<string> => {
  const byRemote = new Map<string | null, Array<string>>();

  for (const push of pushes) {
    const branches = byRemote.get(push.remote) ?? [];

    for (const branch of push.branches) if (!branches.includes(branch)) branches.push(branch);
    byRemote.set(push.remote, branches);
  }

  return [...byRemote].map(([remote, branches]) => pushClause(branches, remote));
};

/**
 * The clauses of `results`: commits, then pushes, then each PR opened, each part of the
 * sentence's comma list. A clause's parts follow one another; `", "` separates clauses.
 */
export const gitClauses = (
  results: ReadonlyArray<GitResult>
): ReadonlyArray<ReadonlyArray<SummaryPart>> => {
  const shas = results.flatMap((r) => (r.kind === "committed" ? [r.sha] : []));
  const pushes = results.filter((r): r is Pushed => r.kind === "pushed");
  const prs = results.flatMap((r) => (r.kind === "opened" ? [r] : []));

  return [
    ...(shas.length === 0 ? [] : [[text(commitClause(shas))]]),
    ...pushClauses(pushes).map((clause) => [text(clause)]),
    ...prs.map(({ title, number, url }): ReadonlyArray<SummaryPart> => [
      text("opened "),
      { kind: "pr", title, number, url },
    ]),
  ];
};

/** Clauses joined into one summary, its first letter capitalized. */
export const joinClauses = (clauses: ReadonlyArray<ReadonlyArray<SummaryPart>>): RunSummary => {
  const parts: Array<SummaryPart> = [];

  for (const part of clauses.flatMap((clause, i) => (i === 0 ? clause : [text(", "), ...clause]))) {
    const last = parts.at(-1);

    // Neighbouring words merge, so a summary without a PR is one part.
    if (part.kind === "text" && last?.kind === "text")
      parts[parts.length - 1] = text(last.text + part.text);
    else parts.push(part);
  }

  const [first, ...rest] = parts;

  if (first?.kind !== "text") return parts;

  return [text(first.text.charAt(0).toUpperCase() + first.text.slice(1)), ...rest];
};

/** The summary as plain words, for labels and tests: "Opened Add invoice export #123". */
export const summaryText = (summary: RunSummary): string =>
  summary.map((part) => (part.kind === "text" ? part.text : prLabel(part))).join("");

/** "Add invoice export #123"; "PR #123" when the title isn't known. */
export const prLabel = (pr: Extract<SummaryPart, { kind: "pr" }>): string =>
  `${pr.title ?? "PR"} #${pr.number}`;
