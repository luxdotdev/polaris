/**
 * Starting a Sweep: the runners this Workspace's sessions already use, newest first, each with
 * the session a new one copies; the default is one other than the last Sweep's, so its re-check
 * can confirm a fix that Sweep's runner made.
 */
import type { AgentSession, HarnessKind, Sweep, WorkspaceId } from "@polaris/protocol";
import type { ModelChoice } from "../../harness/model/models.ts";
import { withDaybreak } from "../../harness/model/daybreak.ts";
import { runnerLabel } from "./copy.ts";

export interface RunnerChoice {
  /** `runnerLabel`. */
  readonly key: string;
  readonly harness: HarnessKind;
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

type Models = Readonly<Partial<Record<string, ModelChoice | null>>>;

/** What a new Sweep runs on: any Harness and Model the Host offers, not only ones in use here. */
export interface SweepRunner {
  readonly harness: HarnessKind;
  readonly model: ModelChoice | null;
  /** The newest session here on this Harness: a Sweep copies its permission mode; null for none. */
  readonly template: AgentSession | null;
}

/**
 * The runner a Sweep starts on: the picked Harness, else `defaultRunner`'s, else the Host's
 * default; its Model is the pick, else that session's, else Settings' saved one.
 */
export const sweepRunner = (input: {
  readonly choices: ReadonlyArray<RunnerChoice>;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly picked: HarnessKind | null;
  readonly models: Models;
  readonly saved: Models;
  readonly fallback: HarnessKind | null;
}): SweepRunner | null => {
  const base = defaultRunner(input.choices, input.sweeps);
  const harness = input.picked ?? base?.harness ?? input.fallback;

  if (harness === null) return null;

  const template =
    base?.harness === harness
      ? base.template
      : (input.choices.find((c) => c.harness === harness)?.template ?? null);

  const fromTemplate =
    template === null
      ? null
      : withDaybreak(
          {
            model: template.model,
            effort: template.effort,
            serviceTier: template.serviceTier ?? null,
          },
          template.daybreak
        );

  return {
    harness,
    model: input.models[harness] ?? fromTemplate ?? input.saved[harness] ?? null,
    template,
  };
};
