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

/** Neighbouring results of one kind, read as one clause: commits, or pushes to one remote. */
type Group =
  | { readonly kind: "committed"; readonly shas: Array<string> }
  | { readonly kind: "pushed"; readonly remote: string | null; readonly branches: Array<string> }
  | Extract<GitResult, { kind: "opened" }>;

const joins = (group: Group | undefined, result: GitResult): boolean => {
  if (group?.kind === "committed") return result.kind === "committed";

  return group?.kind === "pushed" && result.kind === "pushed" && group.remote === result.remote;
};

const added = (group: Group, result: GitResult) => {
  if (group.kind === "committed" && result.kind === "committed") group.shas.push(result.sha);
  else if (group.kind === "pushed" && result.kind === "pushed")
    for (const branch of result.branches)
      if (!group.branches.includes(branch)) group.branches.push(branch);
};

const groupOf = (result: GitResult): Group => {
  if (result.kind === "committed") return { kind: "committed", shas: [result.sha] };

  if (result.kind === "pushed")
    return { kind: "pushed", remote: result.remote, branches: [...result.branches] };

  return result;
};

const clauseOf = (group: Group): ReadonlyArray<SummaryPart> => {
  if (group.kind === "committed") return [text(commitClause(group.shas))];

  if (group.kind === "pushed") return [text(pushClause(group.branches, group.remote))];

  const { title, number, url } = group;

  return [text("opened "), { kind: "pr", title, number, url }];
};

/**
 * The clauses of `results`, in the order the steps ran, each part of the sentence's comma list.
 * Neighbouring commits merge, as do neighbouring pushes to one remote.
 */
export const gitClauses = (
  results: ReadonlyArray<GitResult>
): ReadonlyArray<ReadonlyArray<SummaryPart>> => {
  const groups: Array<Group> = [];

  for (const result of results) {
    const last = groups.at(-1);

    if (last !== undefined && joins(last, result)) added(last, result);
    else groups.push(groupOf(result));
  }

  return groups.map(clauseOf);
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

/** The link's tooltip: "Add invoice export #123 · acme/billing-api". */
export const prTooltip = (pr: Extract<SummaryPart, { kind: "pr" }>): string => {
  const [, owner, name] = /^https:\/\/[^/]+\/([^/]+)\/([^/]+)\//.exec(pr.url) ?? [];

  return owner === undefined || name === undefined
    ? prLabel(pr)
    : `${prLabel(pr)} · ${owner}/${name}`;
};
