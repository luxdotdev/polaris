/**
 * Watch Turns for the Desktop's Navigator smoke (`apps/desktop/scripts/navigatorSmoke.ts`): a
 * bench Harness can't call `message_user` from a Watch Turn, so this commits what a real one
 * writes, through the Session machine, onto a Navigator a live Daemon already started. Run it
 * between Daemons on the same home.
 *
 *   bun apps/daemon/src/constellation/navigator/navigator.uiFixture.ts <home> <navigator id> <text>
 */
import { join } from "node:path";
import {
  DomainEvent,
  type SessionId,
  SessionId as Sid,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { newTurn } from "../delivery/turns.ts";

const E = DomainEvent.cases;

const commit = Effect.fnUntraced(function* (events: ReadonlyArray<DomainEvent>) {
  const store = yield* EventStore;

  yield* store.commit({ commandId: null, decide: () => Effect.succeed(events) });
});

/** The `message_user` update a real Navigator makes, as Claude records the call. */
const messageUser = (turnId: string, text: string, at: string) =>
  TurnItem.cases.ToolCall.make({
    id: `${turnId}-message-user`,
    startedAt: at,
    name: "mcp__polaris__message_user",
    input: { kind: "update", text },
    output: { content: [{ type: "text", text: "Shown to the user." }], isError: false },
    status: "completed",
  });

/** One Watch Turn on the Navigator: started, its items, ended, as `deliverWatch` and a Harness do. */
const watchTurn = Effect.fnUntraced(function* (navigatorId: SessionId, update: string | null) {
  const store = yield* EventStore;
  const model = yield* store.model;
  const record = model.sessions.get(navigatorId);

  const graph = [...model.constellations.values()].find(
    (c) => c.graph.navigatorSessionId === navigatorId
  )?.graph;

  if (record === undefined || graph === undefined)
    return yield* Effect.die(`${navigatorId} is not a Navigator`);
  const lead = model.sessions.get(graph.leadSessionId)?.turns.at(-1);
  const at = new Date().toISOString();

  const turn = newTurn(
    record.session,
    `Polaris · ${graph.name} · the Lead ended a Turn`,
    at,
    undefined,
    TurnTrigger.cases.WatchTurn.make({
      constellationId: graph.id,
      leadTurnIds: lead === undefined ? [] : [lead.id],
      sinceRevision: graph.revision,
    })
  );

  const started = decideSession(record, { type: "turn.send", turn });

  if (started.rejection !== null) return yield* Effect.die(started.rejection);
  yield* commit(started.events);

  const items = [
    TurnItem.cases.AssistantMessage.make({
      id: `${turn.id}-read`,
      text: "Read the Lead's message and the graph; nothing the user must decide yet.",
    }),
    ...(update === null ? [] : [messageUser(turn.id, update, at)]),
  ];

  yield* commit(
    items.map((item) =>
      E.TurnItemCompleted.make({ sessionId: navigatorId, turnId: turn.id, item, subagentId: null })
    )
  );

  const after = (yield* store.model).sessions.get(navigatorId);

  const ended = decideSession(after, {
    type: "harness.turnEnded",
    turnId: turn.id,
    status: "completed",
    error: null,
    checkpoint: null,
    at: new Date().toISOString(),
  });

  if (ended.rejection !== null) return yield* Effect.die(ended.rejection);
  yield* commit(ended.events);
});

/** Two Watch Turns in a row, the second saying `update` to the user. */
export const seedWatchTurns = (navigatorId: SessionId, update: string) =>
  Effect.andThen(watchTurn(navigatorId, null), watchTurn(navigatorId, update));

if (import.meta.main) {
  const [home, navigator, update] = process.argv.slice(2);

  if (home === undefined || navigator === undefined || update === undefined)
    throw new Error("supply <home> <navigator id> <update text>");

  await Effect.runPromise(
    seedWatchTurns(Sid.make(navigator), update).pipe(
      Effect.provide(EventStore.layerSqlite(join(home, "state.sqlite")))
    )
  );
  console.log("seeded 2 Watch Turns");
}
