/**
 * A Client that didn't announce `constellation.navigator` can't decode the triggers Polaris
 * sets (ADR 0122), so it reads a digest or Watch Turn as one without a trigger.
 */
import {
  type Capability,
  DomainEvent,
  EventEnvelope,
  harnessTriggered,
  HostStreamItem,
  SessionStreamItem,
  type Turn,
  TurnDetail,
  TurnPage,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { patchTurn } from "../store/patch.ts";

/** `BackgroundTasksReported` is the one trigger every Client decodes. */
const turnFor = (turn: Turn): Turn =>
  turn.trigger == null || harnessTriggered(turn.trigger)
    ? turn
    : patchTurn(turn, { trigger: null });

const detailFor = (detail: TurnDetail): TurnDetail => {
  const turn = turnFor(detail.turn);

  return turn === detail.turn
    ? detail
    : new TurnDetail({ turn, items: detail.items, subagents: detail.subagents });
};

const eventFor = (event: DomainEvent): DomainEvent =>
  DomainEvent.matchOrElse(
    event,
    {
      TurnStarted: (e) => {
        const turn = turnFor(e.turn);

        return turn === e.turn ? e : DomainEvent.cases.TurnStarted.make({ ...e, turn });
      },
      TurnEnded: (e) => {
        const turn = turnFor(e.turn);

        return turn === e.turn ? e : DomainEvent.cases.TurnEnded.make({ ...e, turn });
      },
    },
    () => event
  );

const envelopeFor = (envelope: EventEnvelope): EventEnvelope => {
  const event = eventFor(envelope.event);

  return event === envelope.event
    ? envelope
    : new EventEnvelope({
        sequence: envelope.sequence,
        occurredAt: envelope.occurredAt,
        commandId: envelope.commandId,
        event,
      });
};

const decodesTriggers = (capabilities: ReadonlyArray<Capability>) =>
  capabilities.includes("constellation.navigator");

/** Identity (null) for Clients that announced `constellation.navigator`. */
export const triggerHostItemsFor = (capabilities: ReadonlyArray<Capability>) =>
  decodesTriggers(capabilities)
    ? null
    : (item: HostStreamItem): HostStreamItem =>
        Predicate.isTagged(item, "Event")
          ? HostStreamItem.cases.Event.make({ envelope: envelopeFor(item.envelope) })
          : item;

/** Identity (null) for Clients that announced `constellation.navigator`: a `session.turns` page. */
export const triggerTurnPageFor = (capabilities: ReadonlyArray<Capability>) =>
  decodesTriggers(capabilities)
    ? null
    : (page: TurnPage): TurnPage =>
        new TurnPage({
          turns: page.turns.map(detailFor),
          sequence: page.sequence,
          hasMore: page.hasMore,
        });

/** Identity (null) for Clients that announced `constellation.navigator`; a snapshot's Turns too. */
export const triggerSessionItemsFor = (capabilities: ReadonlyArray<Capability>) =>
  decodesTriggers(capabilities)
    ? null
    : (item: SessionStreamItem): SessionStreamItem =>
        SessionStreamItem.matchOrElse(
          item,
          {
            Event: (e) => SessionStreamItem.cases.Event.make({ envelope: envelopeFor(e.envelope) }),
            Snapshot: (s) =>
              SessionStreamItem.cases.Snapshot.make({ ...s, turns: s.turns.map(detailFor) }),
          },
          () => item
        );
