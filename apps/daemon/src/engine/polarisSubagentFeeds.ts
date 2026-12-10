import {
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  type SessionId,
  SubagentDetail,
  type Subagent,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import { lastTurn, sessionOf, type ReadModel, type SessionRecord } from "../store/model.ts";
import { finalReply } from "./fork.ts";
import { polarisSubagent } from "./session.subagents.ts";

export const approvalEvents = [
  "ApprovalRequested",
  "ApprovalResolved",
  "ApprovalWithdrawn",
] as const;

const rosterEvents = [
  "SessionCreated",
  "SessionStateChanged",
  "SessionRenamed",
  "SessionModelChanged",
  "SessionChildStopChanged",
  "TurnStarted",
  "TurnEnded",
] as const;

export const isApprovalEvent = DomainEvent.isAnyOf(approvalEvents);

export const isRosterEvent = DomainEvent.isAnyOf(rosterEvents);

/** The spawn link is the sole routing fact; Forks are not Polaris Subagents. */
export const polarisParent = (model: ReadModel, event: DomainEvent) => {
  if (Predicate.isTagged(event, "SessionCreated")) return event.session.subagent?.parentSessionId;
  const owner = sessionOf(event);

  return owner === null ? undefined : model.sessions.get(owner)?.session.subagent?.parentSessionId;
};

export const childrenByParent = (model: ReadModel, only?: SessionId) => {
  const children = new Map<SessionId, Array<SessionRecord>>();

  for (const record of model.sessions.values()) {
    const parent = record.session.subagent?.parentSessionId;

    if (parent === undefined || (only !== undefined && parent !== only)) continue;
    const siblings = children.get(parent);

    if (siblings === undefined) children.set(parent, [record]);
    else siblings.push(record);
  }

  return children;
};

export const hostEvent = (
  envelope: EventEnvelope,
  parent?: SessionId,
  childRow?: Subagent | null
) => {
  if (parent === undefined) return HostStreamItem.cases.Event.make({ envelope });

  if (isApprovalEvent(envelope.event))
    return HostStreamItem.cases.Event.make({ envelope, approvalSessionId: parent });

  return childRow == null
    ? null
    : HostStreamItem.cases.Event.make({ envelope: rowEnvelope(envelope, childRow) });
};

export const rowEnvelope = (envelope: EventEnvelope, subagent: Subagent) =>
  EventEnvelope.make({
    sequence: envelope.sequence,
    occurredAt: envelope.occurredAt,
    commandId: envelope.commandId,
    event:
      subagent.status === "working"
        ? DomainEvent.cases.SubagentStarted.make({ subagent })
        : DomainEvent.cases.SubagentEnded.make({ subagent }),
  });

const REPORT_LIMIT = 16_000;

const settledTurn = (record: SessionRecord) => {
  const turn = lastTurn(record);

  return turn === undefined || turn.status === "working" ? undefined : turn;
};

/** Read only the latest settled Turns, in one query, at the snapshot's sequence. */
export const childDetails = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  children: ReadonlyArray<SessionRecord>,
  upTo: number
) {
  if (children.length === 0) return [];

  const turnIds = children.flatMap((child) => {
    const turn = settledTurn(child);

    return turn === undefined ? [] : [turn.id];
  });

  const items = yield* store.readTurnItems({ turnIds, upTo });

  return children.flatMap((child) => {
    const turn = settledTurn(child);
    const reply = turn === undefined ? null : finalReply(items.get(turn.id));
    const subagent = polarisSubagent(child, reply?.slice(0, REPORT_LIMIT) ?? null);

    return subagent === null ? [] : [SubagentDetail.make({ subagent, items: [] })];
  });
});

/** Replay the routed Approval edges and the last roster change per child through the cut. */
export const childReplay = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  children: ReadonlyArray<SessionRecord>,
  after: number,
  upTo: number,
  roster: boolean
) {
  const eventTypes = roster ? [...approvalEvents, ...rosterEvents] : approvalEvents;

  const grouped = yield* Effect.forEach(children, (child) =>
    store.readEvents({ after, upTo, sessionId: child.session.id, eventTypes })
  );

  const approvals = grouped.flatMap((events) =>
    events.filter(({ event }) => isApprovalEvent(event))
  );

  if (!roster) return approvals;

  const updated = children.flatMap((child, i) => {
    const latest = grouped[i]?.findLast(({ event }) => isRosterEvent(event));

    return latest === undefined ? [] : [{ child, latest }];
  });

  const details = yield* childDetails(
    store,
    updated.map(({ child }) => child),
    upTo
  );

  const reports = new Map(details.map(({ subagent }) => [subagent.id, subagent]));

  return [
    ...approvals,
    ...updated.flatMap(({ child, latest }) => {
      const row = polarisSubagent(child);
      const detail = row === null ? undefined : reports.get(row.id);

      return detail === undefined ? [] : [rowEnvelope(latest, detail)];
    }),
  ];
});
