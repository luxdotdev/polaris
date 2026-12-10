/**
 * The session machine's Subagent rules (README.md here): what each Harness
 * report or departure records. A Subagent is recorded only for the Turn in
 * flight, may outlive that Turn, and ends when the Harness says so, or
 * `interrupted` when the Harness goes away first.
 */
import {
  DomainEvent,
  Subagent,
  SubagentId,
  SubagentSource,
  type SubagentStatus,
} from "@polaris/protocol";
import { Match } from "effect";
import { lastTurn, type SessionRecord } from "../store/model.ts";
import type { SessionInput } from "./session.inputs.ts";

/** A Polaris row addresses the spawn Turn; its status and report belong to the child. */
export const polarisSubagent = (record: SessionRecord, report: string | null = null) => {
  const { session } = record;
  const link = session.subagent;

  if (link === undefined) return null;
  const turn = lastTurn(record);

  const status =
    link.stopPending === true
      ? "working"
      : Match.value(session.state).pipe(
          Match.when("starting", () => "working" as const),
          Match.when("failed", () => "failed" as const),
          Match.when("archived", () =>
            turn === undefined || turn.status === "working" ? ("interrupted" as const) : turn.status
          ),
          Match.orElse(() => turn?.status ?? "working")
        );

  const source = { sessionId: session.id, harness: session.harness, name: link.name };

  return Subagent.make({
    id: SubagentId.make(`polaris:${session.id}`),
    sessionId: link.parentSessionId,
    turnId: link.parentTurnId,
    source: SubagentSource.cases.Polaris.make(
      link.stopPending === true ? { ...source, stopPending: true } : source
    ),
    parentItemId: link.parentItemId ?? null,
    title: session.title,
    agent: null,
    model: session.model,
    background: link.background,
    status,
    startedAt: session.createdAt,
    endedAt: status === "working" ? null : (turn?.endedAt ?? session.updatedAt),
    report: status === "working" ? null : report,
  });
};

const endedAs = (
  subagent: Subagent,
  status: SubagentStatus,
  at: string,
  report: string | null = subagent.report ?? null
) =>
  DomainEvent.cases.SubagentEnded.make({
    subagent: new Subagent({
      id: subagent.id,
      sessionId: subagent.sessionId,
      turnId: subagent.turnId,
      parentItemId: subagent.parentItemId,
      title: subagent.title,
      agent: subagent.agent,
      model: subagent.model,
      background: subagent.background,
      report,
      status,
      startedAt: subagent.startedAt,
      endedAt: at,
    }),
  });

/** A Subagent the Harness spawned: recorded for the Turn in flight only, and once. */
export const subagentStarted = (
  record: SessionRecord,
  subagent: Subagent
): ReadonlyArray<DomainEvent> =>
  record.turns.find((t) => t.status === "working")?.id === subagent.turnId &&
  !record.subagents.has(subagent.id)
    ? [DomainEvent.cases.SubagentStarted.make({ subagent })]
    : [];

type SubagentEndedInput = Extract<SessionInput, { type: "harness.subagentEnded" }>;

/** The Harness reports a Subagent done; one that isn't open (a repeat, a stale report) changes nothing. */
export const subagentEnded = (
  record: SessionRecord,
  event: SubagentEndedInput
): ReadonlyArray<DomainEvent> => {
  const open = record.subagents.get(event.subagentId);

  return open === undefined ? [] : [endedAs(open, event.status, event.at, event.report ?? null)];
};

/** The Harness went away (exit, restart, failure, Archive): what it left open ends `interrupted`. */
export const endBackgroundWork = (record: SessionRecord, at: string): Array<DomainEvent> => [
  ...(record.session.backgroundTasks.length > 0 || record.session.backgroundReportsPending
    ? [
        DomainEvent.cases.SessionBackgroundTasksChanged.make({
          sessionId: record.session.id,
          tasks: [],
        }),
      ]
    : []),
  ...[...record.subagents.values()].map((subagent) => endedAs(subagent, "interrupted", at)),
];
