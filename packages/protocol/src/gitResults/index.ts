/**
 * The result summary of a shell tool call that ran git: what it committed, pushed and opened,
 * read from the command and its output alone (no network, no GitHub API). Every Client can use it.
 */
import { commitShas, openedPrs, pushResults } from "./output.ts";
import { type GitStep, gitSteps } from "./steps.ts";

export type GitResult =
  | { readonly kind: "committed"; readonly sha: string }
  /** `remote`: null for origin, or when the command didn't name one. */
  | {
      readonly kind: "pushed";
      readonly branches: ReadonlyArray<string>;
      readonly remote: string | null;
    }
  /** `title`: null when neither the command nor gh's output gives it. */
  | {
      readonly kind: "opened";
      readonly title: string | null;
      readonly number: number;
      readonly url: string;
    };

const MENTIONS = /\b(git|gh)\b/;

interface Evidence {
  readonly shas: ReadonlyArray<string>;
  readonly pushes: ReadonlyArray<{ readonly branches: ReadonlyArray<string> }>;
  readonly prs: ReadonlyArray<{ readonly url: string; readonly number: number }>;
}

const resultOf = (step: GitStep, index: number, evidence: Evidence): GitResult | null => {
  switch (step.kind) {
    case "commit": {
      const sha = evidence.shas[index];

      return sha === undefined ? null : { kind: "committed", sha };
    }

    case "push": {
      const branches = evidence.pushes[index]?.branches ?? [];
      const remote = step.remote === "origin" ? null : step.remote;

      return branches.length === 0 ? null : { kind: "pushed", branches, remote };
    }

    case "pr": {
      const pr = evidence.prs[index];

      return pr === undefined ? null : { kind: "opened", title: step.title, ...pr };
    }
  }
};

/**
 * What the git steps of `command` did, in the order they ran. A step shows only when its output
 * says it succeeded, so a failed step (and any it stopped) is left out.
 */
export const gitResults = (command: string, output: string): ReadonlyArray<GitResult> => {
  if (!MENTIONS.test(command)) return [];
  const steps = gitSteps(command);

  if (steps.length === 0) return [];

  const evidence: Evidence = {
    shas: commitShas(output),
    pushes: pushResults(output),
    prs: openedPrs(output),
  };

  const seen = { commit: 0, push: 0, pr: 0 };

  return steps.flatMap((step) => {
    const result = resultOf(step, seen[step.kind], evidence);
    seen[step.kind] += 1;

    return result === null ? [] : [result];
  });
};
