/**
 * A Subagent as the thread shows it (ADR 0143): under the Turn that started it, its moon, name,
 * model and Harness, state, and its report once it has one.
 */
import {
  type HarnessKind,
  type ModelId,
  type SessionId,
  type Subagent,
  type SubagentStatus,
  type Turn,
  TurnTrigger,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { HeldSubagent } from "./fold.ts";

export interface SubagentLine {
  readonly id: string;
  /** "neon" for a Polaris Subagent, the Harness's helper kind ("Explore"), else "subagent". */
  readonly name: string;
  /** Its job in a few words. */
  readonly title: string;
  readonly model: ModelId | null;
  /** Its own Harness for a Polaris Subagent; null runs on the parent's. */
  readonly harness: HarnessKind | null;
  /** A Polaris Subagent's own session, to open and message; null for a Harness's. */
  readonly session: SessionId | null;
  readonly status: SubagentStatus;
  /** "working", "done", "failed", "stopped", as the Desktop App says it. */
  readonly state: string;
  /** Its Markdown report once it has finished with one. */
  readonly report: string | null;
  /** Its place among the session's Subagents, which picks its moon. */
  readonly moon: number;
}

const STATE_WORDS: Readonly<Record<SubagentStatus, string>> = {
  working: "working",
  completed: "done",
  failed: "failed",
  interrupted: "stopped",
};

/** Its own Harness when Polaris started it; a Harness's Subagent shares its parent's. */
export const subagentHarness = (subagent: Subagent): HarnessKind | null =>
  subagent.source === undefined
    ? null
    : Match.value(subagent.source).pipe(
        Match.tagsExhaustive({ Harness: () => null, Polaris: ({ harness }) => harness })
      );

const nameOf = ({ source, agent }: Subagent): string =>
  Predicate.isTagged(source, "Polaris") ? source.name : (agent ?? "subagent");

const reportOf = (subagent: Subagent): string | null => {
  const report = subagent.report?.trim() ?? "";

  return subagent.status === "working" || report === "" ? null : report;
};

export const subagentLine = ({ subagent, moon }: HeldSubagent): SubagentLine => ({
  id: subagent.id,
  name: nameOf(subagent),
  title: subagent.title,
  model: subagent.model,
  harness: subagentHarness(subagent),
  session: Predicate.isTagged(subagent.source, "Polaris") ? subagent.source.sessionId : null,
  status: subagent.status,
  state: STATE_WORDS[subagent.status],
  report: reportOf(subagent),
  moon,
});

/**
 * The quiet line in place of a Turn Polaris began with Subagent reports (ADR 0143), as the
 * Desktop App says it: "A subagent reported", "3 subagents reported"; null for any other Turn.
 */
export const reportsLine = ({ trigger }: Pick<Turn, "trigger">): string | null => {
  if (trigger == null || !TurnTrigger.guards.SubagentsReported(trigger)) return null;
  const count = trigger.reports.length;

  return count === 1
    ? "A subagent reported"
    : `${count.toLocaleString("en-US")} subagents reported`;
};
