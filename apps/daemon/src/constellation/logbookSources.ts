import type { AttemptId, Constellation, ConstellationEvent, LogbookEntry } from "@polaris/protocol";
import { Match } from "effect";
import type { ConstellationRecord } from "../store/constellation.ts";
import { operatorSources } from "../store/operatorSources.ts";
import {
  localWorkerSources,
  planSources,
  proposalSources,
  type TextSources,
} from "./taskSources.ts";

type Event<Tag extends ConstellationEvent["_tag"]> = Extract<ConstellationEvent, { _tag: Tag }>;

const worker = (graph: Constellation, id: AttemptId | null) =>
  localWorkerSources(
    graph,
    graph.attempts.find((a) => a.id === id)
  );

const combined = (sources: ReadonlyArray<TextSources>): TextSources =>
  sources.some((ids) => ids === undefined)
    ? undefined
    : [...new Set(sources.flatMap((ids) => ids ?? []))];

export const reviewSources = (
  record: ConstellationRecord,
  e: Event<"AttemptRejected">
): TextSources => {
  if (e.by === "user" || e.actor != null) return [];

  if (e.by !== "inspector") return [record.graph.leadSessionId];
  const inspector = record.graph.attempts.find((a) => a.id === e.attemptId)?.inspection;

  return inspector == null ? undefined : [inspector.sessionId];
};

export const settlementSources = (
  graph: Constellation,
  e: Event<"AttemptSettled">
): TextSources => {
  const source = worker(graph, e.attemptId);

  return e.outcome === "failed" ? source : combined([source, [graph.leadSessionId]]);
};

/** Attribute the row to the Session(s) that wrote it, against the graph immediately before the event. */
export const logbookEntrySources = (
  record: ConstellationRecord,
  event: ConstellationEvent,
  row: LogbookEntry
): TextSources => {
  const { graph } = record;
  const inspector = (id: AttemptId) => graph.attempts.find((a) => a.id === id)?.inspection;

  return Match.value(event).pipe(
    Match.tag("OperatorMessageSent", (e) => operatorSources(record, e)),
    Match.tag("LogbookNoted", (e) => {
      if (e.author === "lead") return [graph.leadSessionId];

      return e.author === "worker" ? worker(graph, e.attemptId) : [];
    }),
    Match.tag("AttemptRejected", (e) => reviewSources(record, e)),
    Match.tag("ClaimHandedUp", () => [graph.leadSessionId]),
    Match.tag("TaskDeclared", (e) => planSources(graph, e.by)),
    Match.tag("ConstellationStarted", (e) => [e.constellation.leadSessionId]),
    Match.tag("ProposalAccepted", (e) => proposalSources(record, e.proposalId)),
    Match.tag("TaskEdited", (e) => {
      const prior = record.taskSources.get(e.task.id);

      return combined(
        [e.task.title, e.task.brief, ...e.task.criteria].map((text) =>
          prior?.has(text) ? prior.get(text) : planSources(graph, e.by)
        )
      );
    }),
    Match.tag("InspectionRecorded", (e) => {
      const source = inspector(e.attemptId);

      return source?.id === e.inspectionId ? [source.sessionId] : undefined;
    }),
    Match.tag("AttemptAccepted", (e) => {
      const source = inspector(e.attemptId);

      return combined([
        worker(graph, e.attemptId),
        [source?.state === "accepted" ? source.sessionId : graph.leadSessionId],
      ]);
    }),
    Match.tag("AttemptSettled", (e) => settlementSources(graph, e)),
    Match.tag("AttemptProgressed", "AttemptClaimed", (e) => worker(graph, e.attemptId)),
    Match.tag("PeerMessage", (e) => worker(graph, e.from)),
    Match.tag("NotificationQueued", () => worker(graph, row.attemptId)),
    Match.tag("ClaimApproved", "OperatorMessageResolved", () => []),
    Match.orElse(() => undefined)
  );
};
