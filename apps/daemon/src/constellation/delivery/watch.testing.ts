import {
  CommandId,
  ConstellationSettings,
  DomainEvent,
  SessionId,
  TurnItem,
  Workspace,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { navigatorLeadId } from "../navigator/index.ts";
import { Constellations } from "../service.ts";
import { finish, send, session, WORKER } from "./testing.ts";

export const NAV = SessionId.make("navigator");

export const LEAD = navigatorLeadId(CID);

export const commandId = () => CommandId.make(crypto.randomUUID());

/** The Clock's time, as the graph's commands read it. */
export const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

/** A Constellation the Navigator started: its Lead is working on the brief. */
export const navigated = Effect.gen(function* () {
  // Session commits read the wall clock; start the Clock the graph reads beside it.
  yield* TestClock.setTime(Date.now());
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[NAV, WORKER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
  yield* (yield* Constellations).command(
    { kind: "session", sessionId: NAV },
    commandId(),
    C.Plan.make({
      constellationId: CID,
      start: {
        workspaceId: WS,
        name: "Build",
        leadSessionId: NAV,
        settings: new ConstellationSettings({ navigator: true }),
      },
      operations: [],
    })
  );
});

export const user = { kind: "user" as const };

export const leadSays = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)!.turns.find((t) => t.status === "working")!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });

  return turn.id;
});

/** The Lead's working Turn says `text` and ends. */
export const leadEnds = Effect.fnUntraced(function* (text: string) {
  const id = yield* leadSays(text);
  yield* finish(LEAD, "completed", yield* clock);

  return id;
});

export const leadTurn = Effect.fnUntraced(function* (text: string) {
  yield* send(LEAD, "Continue");

  return yield* leadEnds(text);
});

export const record = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!;
});
