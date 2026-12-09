import {
  CommandId,
  ConstellationSettings,
  DomainEvent,
  SessionId,
  Workspace,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { navigatorLeadId } from "../navigator/index.ts";
import { Constellations } from "../service.ts";
import { session, WORKER } from "./testing.ts";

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
