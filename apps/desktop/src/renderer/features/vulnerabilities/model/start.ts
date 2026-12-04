/**
 * Starting a Sweep: the runners this Workspace's sessions already use, newest first, each with
 * the session a new one copies; the default is one other than the last Sweep's, so its re-check
 * can confirm a fix that Sweep's runner made.
 */
import type { AgentSession, Sweep, WorkspaceId } from "@polaris/protocol";
import { runnerLabel } from "./copy.ts";

export interface RunnerChoice {
  /** `runnerLabel`. */
  readonly key: string;
  readonly harness: string;
  readonly model: string | null;
  /** The newest session on this runner: a new Sweep copies its permission mode and effort. */
  readonly template: AgentSession;
}

export const runnerChoices = (
  sessions: Iterable<AgentSession>,
  workspaceId: WorkspaceId,
  /** Review Checkouts' paths: the Reviewer's own sessions never start a Sweep. */
  reviewPaths: ReadonlySet<string>
): ReadonlyArray<RunnerChoice> => {
  const byKey = new Map<string, RunnerChoice>();

  const newest = [...sessions]
    .filter((s) => s.workspaceId === workspaceId && !reviewPaths.has(s.cwd))
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  for (const session of newest) {
    const key = runnerLabel(session.harness, session.model);

    if (!byKey.has(key))
      byKey.set(key, { key, harness: session.harness, model: session.model, template: session });
  }

  return [...byKey.values()];
};

export const defaultRunner = (
  choices: ReadonlyArray<RunnerChoice>,
  sweeps: ReadonlyArray<Sweep>
): RunnerChoice | null => {
  const last = sweeps.at(-1);
  const lastKey = last === undefined ? null : runnerLabel(last.harness, last.model);

  return choices.find((c) => c.key !== lastKey) ?? choices[0] ?? null;
};
