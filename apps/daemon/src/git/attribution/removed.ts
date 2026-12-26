/**
 * The Agent Sessions of Workspaces removed since (ADR 0086), read back from the event log for a
 * Teammate (ADR 0153): what they wrote in a checkout they shared is still theirs. Never shown.
 */
import { basename } from "node:path";
import {
  type AgentSession,
  DomainEvent,
  type EventEnvelope,
  type SessionId,
  Subagent,
  SubagentDetail,
  type SubagentId,
  Turn,
  type TurnId,
  TurnItem,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Schema, Struct } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import { inJson } from "../../store/naming.ts";
import type { Sessions, SessionTurns, WorktreePaths } from "./neighbours.ts";
import { type LeftStore, ReadTurns } from "./outliving.ts";

export type ReachStore = LeftStore & Pick<EventStore["Service"], "turnsNaming" | "readEvents">;

export interface HostSessions {
  readonly sessions: Sessions;
  readonly worktrees: WorktreePaths;
  readonly sequence: number;
}

interface RemovedTurn {
  readonly record: SessionTurns;
  readonly turn: Turn;
  readonly subagents: ReadonlyArray<Subagent>;
  /** Where its events start in the log. */
  readonly from: number;
}

interface Removed {
  /** The last removal these were read after. */
  readonly through: number;
  readonly sessions: Sessions;
  readonly turns: ReadonlyMap<TurnId, RemovedTurn>;
}

/** A removed session's work was over by then, recorded or not: only an archived one can be. */
interface Gone {
  readonly session: AgentSession;
  readonly at: string;
}

const goneSession = ({ session, at }: Gone, events: ReadonlyArray<EventEnvelope>) => {
  const turns = new Map<TurnId, { readonly turn: Turn; readonly from: number }>();
  const agents = new Map<SubagentId, Subagent>();

  for (const { sequence, event } of events) {
    if (DomainEvent.guards.TurnStarted(event) || DomainEvent.guards.TurnEnded(event)) {
      const { turn } = event;
      const from = turns.get(turn.id)?.from ?? sequence;
      turns.set(turn.id, {
        turn: new Turn({
          ...Struct.omit(turn, ["prompt", "endedAt"]),
          prompt: "",
          endedAt: turn.endedAt ?? at,
        }),
        from,
      });
    }

    if (DomainEvent.guards.SubagentStarted(event) || DomainEvent.guards.SubagentEnded(event))
      agents.set(event.subagent.id, event.subagent);
  }

  const record: SessionTurns = {
    session: {
      ...Struct.pick(session, ["id", "title", "cwd", "subagent", "origin", "worktreeId"]),
      turnCount: turns.size,
    },
    turns: [...turns.values()].map(({ turn }) => turn).toSorted((a, b) => a.index - b.index),
    // One whose end was never recorded may have outlived any number of Turns.
    subagents: new Map([...agents].filter(([, { endedAt }]) => endedAt === null)),
  };

  const ended = [...agents.values()].map(
    (agent) => new Subagent({ ...Struct.omit(agent, ["endedAt"]), endedAt: agent.endedAt ?? at })
  );

  return [...turns.values()].map(({ turn, from }): RemovedTurn => ({
    record,
    turn,
    from,
    subagents: ended.filter(({ turnId }) => turnId === turn.id),
  }));
};

const readRemoved = Effect.fn("git.readRemoved")(function* (
  store: Pick<ReachStore, "readEvents">,
  removals: ReadonlyMap<WorkspaceId, string>,
  through: number
) {
  const created = yield* store.readEvents({
    after: 0,
    upTo: through,
    sessionId: null,
    eventTypes: ["SessionCreated"],
    includeAllStreams: true,
  });

  const gone = created.flatMap(({ event }): ReadonlyArray<Gone> => {
    if (!DomainEvent.guards.SessionCreated(event)) return [];
    const at = removals.get(event.session.workspaceId);

    return at === undefined ? [] : [{ session: event.session, at }];
  });

  const turns = (yield* Effect.forEach(gone, (one) =>
    Effect.map(
      store.readEvents({
        after: 0,
        upTo: through,
        sessionId: one.session.id,
        eventTypes: ["TurnStarted", "TurnEnded", "SubagentStarted", "SubagentEnded"],
      }),
      (events) => goneSession(one, events)
    )
  )).flat();

  return {
    through,
    sessions: new Map(turns.map(({ record }) => [record.session.id, record])),
    turns: new Map(turns.map((one) => [one.turn.id, one])),
  } satisfies Removed;
});

/** Read once after each removal: nothing is added to a removed session. */
const known = new WeakMap<ReachStore["readEvents"], Removed>();

const removedFrom = Effect.fnUntraced(function* (store: ReachStore, upTo: number) {
  const events = yield* store.readEvents({
    after: 0,
    upTo,
    sessionId: null,
    eventTypes: ["WorkspaceRemoved"],
    includeAllStreams: true,
  });

  const last = events.at(-1);

  if (last === undefined) return null;
  const held = known.get(store.readEvents);

  if (held?.through === last.sequence) return held;

  const removals = new Map(
    events.flatMap(({ event, occurredAt }): ReadonlyArray<readonly [WorkspaceId, string]> =>
      DomainEvent.guards.WorkspaceRemoved(event) ? [[event.workspaceId, occurredAt]] : []
    )
  );

  const removed = yield* readRemoved(store, removals, last.sequence);
  known.set(store.readEvents, removed);

  return removed;
});

/** What a removed session's Turn did, its own items and its Subagents', each at its latest. */
const itemsOf = Effect.fnUntraced(function* (
  store: ReachStore,
  { through }: Removed,
  { record, turn, from }: RemovedTurn
) {
  const events = yield* store.readEvents({
    after: from,
    upTo: through,
    sessionId: record.session.id,
    eventTypes: ["TurnItemCompleted"],
  });

  const lists = new Map<SubagentId | null, Map<string, TurnItem>>();

  for (const { event } of events) {
    if (!DomainEvent.guards.TurnItemCompleted(event) || event.turnId !== turn.id) continue;
    const list = lists.get(event.subagentId) ?? new Map<string, TurnItem>();
    lists.set(event.subagentId, list.set(event.item.id, event.item));
  }

  return (by: SubagentId | null) => [...(lists.get(by)?.values() ?? [])];
});

const naming = new ReadTurns<boolean>();

const written = Schema.encodeSync(Schema.fromJsonString(TurnItem));

const folded = (text: string) => text.normalize("NFC").toLowerCase();

/** `store`, answering for the Turns of removed sessions too. */
const withTurnsOf = <S extends ReachStore>(store: S, removed: Removed): S => {
  const among = (turnIds: ReadonlyArray<TurnId>) =>
    turnIds.flatMap((id) => removed.turns.get(id) ?? []);

  const without = (turnIds: ReadonlyArray<TurnId>) =>
    turnIds.filter((id) => !removed.turns.has(id));

  /** Whether an item holds the name of a folder of `paths`, in any spelling a volume may take. */
  const names = Effect.fnUntraced(function* (one: RemovedTurn, paths: ReadonlyArray<string>) {
    const words = [...new Set(paths.map((path) => folded(inJson(basename(path)))))];
    const key = [one.turn.id, ...words].join("\0");
    const held = naming.get(one.record, key, 0);

    if (held !== undefined) return held;
    const listed = yield* itemsOf(store, removed, one);
    const all = [null, ...one.subagents.map(({ id }) => id)].flatMap(listed);

    const found = all.some((item) => {
      const text = folded(written(item));

      return words.some((word) => text.includes(word));
    });

    naming.keep(one.record, key, 0, found);

    return found;
  });

  const reads: ReachStore = {
    readEvents: store.readEvents,
    readTurns: (options) => {
      const record = removed.sessions.get(options.sessionId);

      if (record === undefined) return store.readTurns(options);
      const before = "beforeIndex" in options ? options.beforeIndex : null;
      const turns = record.turns.filter(({ index }) => before === null || index < before);

      return Effect.succeed(options.limit === null ? turns : turns.slice(-options.limit));
    },
    readTurn: (options) => {
      const one = removed.turns.get(options.turnId);

      return one === undefined ? store.readTurn(options) : Effect.succeed(one.turn);
    },
    lastItems: ({ turnIds, upTo }) => store.lastItems({ turnIds: without(turnIds), upTo }),
    turnsNaming: (options) =>
      Effect.zipWith(
        store.turnsNaming({ ...options, turnIds: without(options.turnIds) }),
        Effect.filter(among(options.turnIds), (one) => names(one, options.paths)),
        (ids, gone) => [...ids, ...gone.map(({ turn }) => turn.id)]
      ),
    readTurnItems: Effect.fnUntraced(function* ({ turnIds, upTo }) {
      const items = new Map(yield* store.readTurnItems({ turnIds: without(turnIds), upTo }));

      for (const one of among(turnIds))
        items.set(one.turn.id, (yield* itemsOf(store, removed, one))(null));

      return items;
    }),
    readSubagents: Effect.fnUntraced(function* ({ turnIds, upTo }) {
      const found = new Map(yield* store.readSubagents({ turnIds: without(turnIds), upTo }));

      for (const one of among(turnIds)) {
        if (one.subagents.length === 0) continue;
        const listed = yield* itemsOf(store, removed, one);
        found.set(
          one.turn.id,
          one.subagents.map(
            (subagent) => new SubagentDetail({ subagent, items: listed(subagent.id) })
          )
        );
      }

      return found;
    }),
  };

  return { ...store, ...reads };
};

/** The Host's sessions with those of removed Workspaces, and a store that answers for them too. */
export const withRemoved = Effect.fnUntraced(function* <S extends ReachStore>(
  store: S,
  { sessions, worktrees, sequence }: HostSessions
) {
  const host: HostSessions = { sessions, worktrees, sequence };
  const removed = yield* removedFrom(store, sequence);

  if (removed === null || removed.sessions.size === 0) return { store, host };
  const all = new Map<SessionId, SessionTurns>([...removed.sessions, ...sessions]);

  return { store: withTurnsOf(store, removed), host: { ...host, sessions: all } };
});
