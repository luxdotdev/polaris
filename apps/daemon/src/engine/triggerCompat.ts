import {
  type Capability,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  SessionStreamItem,
  type Turn,
  TurnDetail,
  TurnPage,
  TurnTrigger,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { patchTurn } from "../store/patch.ts";

/** Each capability adds only its own Polaris-authored Turn triggers. */
const turnProjector = (capabilities: ReadonlyArray<Capability>) => {
  const navigator = capabilities.includes("constellation.navigator");
  const subagents = capabilities.includes("session.polaris-subagents");

  if (navigator && subagents) return null;

  return (turn: Turn): Turn => {
    const trigger = turn.trigger;

    if (trigger == null) return turn;

    const understood = TurnTrigger.match(trigger, {
      BackgroundTasksReported: () => true,
      ConstellationDigest: () => navigator,
      WatchTurn: () => navigator,
      SubagentsReported: () => subagents,
    });

    return understood ? turn : patchTurn(turn, { trigger: null });
  };
};

type TurnProjector = NonNullable<ReturnType<typeof turnProjector>>;

const detailFor =
  (project: TurnProjector) =>
  (detail: TurnDetail): TurnDetail => {
    const turn = project(detail.turn);

    return turn === detail.turn
      ? detail
      : new TurnDetail({ turn, items: detail.items, subagents: detail.subagents });
  };

const eventFor = (project: TurnProjector, event: DomainEvent): DomainEvent =>
  DomainEvent.matchOrElse(
    event,
    {
      TurnStarted: (e) => {
        const turn = project(e.turn);

        return turn === e.turn ? e : DomainEvent.cases.TurnStarted.make({ ...e, turn });
      },
      TurnEnded: (e) => {
        const turn = project(e.turn);

        return turn === e.turn ? e : DomainEvent.cases.TurnEnded.make({ ...e, turn });
      },
    },
    () => event
  );

const envelopeFor = (project: TurnProjector, envelope: EventEnvelope): EventEnvelope => {
  const event = eventFor(project, envelope.event);

  return event === envelope.event
    ? envelope
    : new EventEnvelope({
        sequence: envelope.sequence,
        occurredAt: envelope.occurredAt,
        commandId: envelope.commandId,
        event,
      });
};

export const triggerHostItemsFor = (capabilities: ReadonlyArray<Capability>) => {
  const project = turnProjector(capabilities);

  return project === null
    ? null
    : (item: HostStreamItem): HostStreamItem =>
        Predicate.isTagged(item, "Event")
          ? HostStreamItem.cases.Event.make({
              ...item,
              envelope: envelopeFor(project, item.envelope),
            })
          : item;
};

export const triggerTurnPageFor = (capabilities: ReadonlyArray<Capability>) => {
  const project = turnProjector(capabilities);

  return project === null
    ? null
    : (page: TurnPage): TurnPage =>
        new TurnPage({
          sequence: page.sequence,
          hasMore: page.hasMore,
          turns: page.turns.map(detailFor(project)),
        });
};

export const triggerSessionItemsFor = (capabilities: ReadonlyArray<Capability>) => {
  const project = turnProjector(capabilities);

  return project === null
    ? null
    : (item: SessionStreamItem): SessionStreamItem =>
        SessionStreamItem.matchOrElse(
          item,
          {
            Event: (e) =>
              SessionStreamItem.cases.Event.make({
                ...e,
                envelope: envelopeFor(project, e.envelope),
              }),
            Snapshot: (s) =>
              SessionStreamItem.cases.Snapshot.make({
                ...s,
                turns: s.turns.map(detailFor(project)),
              }),
          },
          () => item
        );
};
