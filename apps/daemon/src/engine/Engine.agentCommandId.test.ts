import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, CommandId, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { Rpc } from "effect/rpc";
import { EventStore } from "../store/EventStore.ts";
import { ConnectionActor } from "../transport/actor.ts";
import { Engine } from "./Engine.ts";
import { dispatchForClient } from "./rpc.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const CALLER = SessionId.make("caller");

const OTHER = SessionId.make("other-caller");

const TARGET = SessionId.make("target");

/** What a caller could put in the id: prose the target's readers must never see. */
const PROSE = CommandId.make("Acme billing outage");

const agent = (sessionId: SessionId) =>
  new Rpc.ServerClient(1).annotate(ConnectionActor, { kind: "agentSession", sessionId });

const driver = () =>
  makeFakeDriver("codex", { steer: true, recallSteer: () => Effect.succeed(true) });

const run = (
  codex: ReturnType<typeof driver>,
  program: (send: {
    readonly as: (
      caller: SessionId | null,
      commandId: CommandId,
      command: Command
    ) => ReturnType<typeof dispatchForClient>;
    /** Every command id the store holds on an event. */
    readonly ids: Effect.Effect<ReadonlyArray<string | null>, unknown>;
  }) => Effect.Effect<void, unknown, EventStore>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;

      const as = (caller: SessionId | null, commandId: CommandId, command: Command) =>
        dispatchForClient(
          engine,
          caller === null ? new Rpc.ServerClient(2) : agent(caller),
          { commandId, command },
          true
        );

      yield* as(
        null,
        cid(),
        Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null })
      );
      const workspaceId = [...(yield* store.model).workspaces.keys()][0]!;

      for (const sessionId of [CALLER, OTHER, TARGET])
        yield* as(
          null,
          cid(),
          Command.cases.StartSession.make({
            sessionId,
            workspaceId,
            harness: "codex",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "Work",
            attachments: [],
          })
        );
      yield* waitUntil(() => codex.latest(TARGET)?.turns.length === 1);
      yield* waitFor((m) => m.sessions.get(TARGET)?.session.state === "working");

      yield* program({
        as,
        ids: Effect.gen(function* () {
          const upTo = (yield* store.model).sequence;

          const events = yield* store.readEvents({
            sessionId: null,
            after: 0,
            upTo,
            includeAllStreams: true,
          });

          return events.map((event) => event.commandId);
        }),
      });
    }).pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [codex],
        })
      )
    )
  );

const rename = (title: string, sessionId = TARGET) =>
  Command.cases.RenameSession.make({ sessionId, title });

test("V-83: an agent's command id reaches another session's events as a digest, and a retry acts once", () =>
  run(driver(), ({ as, ids }) =>
    Effect.gen(function* () {
      const store = yield* EventStore;
      const first = yield* as(CALLER, PROSE, rename("One"));
      const retried = yield* as(CALLER, PROSE, rename("One"));

      expect(retried.sequence).toBe(first.sequence);
      expect(yield* ids).not.toContain(PROSE);
      expect((yield* ids).filter((id) => /^agent:[0-9a-f]{64}$/.test(id ?? ""))).not.toEqual([]);

      // Another session's equal id is its own command, not a retry of this one.
      yield* as(OTHER, PROSE, rename("Two"));
      expect((yield* store.model).sessions.get(TARGET)?.session.title).toBe("Two");
    })
  ));

test("the user's ids, and an agent's to its own session, stay as sent", () =>
  run(driver(), ({ as, ids }) =>
    Effect.gen(function* () {
      const user = CommandId.make("user-id");
      const own = CommandId.make("own-id");
      yield* as(null, user, rename("One"));
      yield* as(CALLER, own, rename("Mine", CALLER));

      expect(yield* ids).toContain(user);
      expect(yield* ids).toContain(own);
    })
  ));

test.each([
  ["a refused command", PROSE, Command.cases.Retry.make({ sessionId: TARGET })],
  ["a reserved id", CommandId.make("schedule:s1"), rename("One")],
])("%s names the id the agent sent", (_name, id, command) =>
  run(driver(), ({ as }) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(as(CALLER, id, command));

      expect(Predicate.isTagged(error, "CommandRejected") && error.commandId).toBe(id);
    })
  )
);

test("an agent takes back its own steer of another session by the id it sent", () => {
  const codex = driver();

  return run(codex, ({ as }) =>
    Effect.gen(function* () {
      const steerId = CommandId.make("steer-one");
      yield* as(CALLER, steerId, Command.cases.Steer.make({ sessionId: TARGET, text: "use tabs" }));

      const answer = yield* as(
        CALLER,
        cid(),
        Command.cases.RecallSteer.make({ sessionId: TARGET, steerId })
      );

      const harness = codex.latest(TARGET)!;
      expect(answer.recall).toBe("withdrawn");
      expect(harness.recalls).toEqual([harness.steerIds[0]!]);
      expect(harness.steerIds).not.toContain(steerId);
    })
  );
});
