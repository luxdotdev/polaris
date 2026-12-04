import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  DomainEvent,
  type PermissionMode,
  type SessionId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Result } from "effect";
import { ONE, sweepingEvents, TWO } from "../../constellation/sweeps/testing.ts";
import { AT, LEAD } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  safeSessionDefaults,
  sessionControl,
  type SessionControlInput,
  sessionStartCommand,
} from "./control.ts";

const workspaceId = WorkspaceId.make("ws");

const fromClient = () =>
  sessionStartCommand({ workspaceId, harness: "codex" }, { prompt: "Work" }, safeSessionDefaults)
    .permissionMode;

const fromSession = (own: PermissionMode, asked?: PermissionMode) => {
  const input =
    asked === undefined ? { prompt: "Work" } : { prompt: "Work", permissionMode: asked };

  return sessionStartCommand(
    { workspaceId, harness: "codex", permissionMode: own },
    input,
    safeSessionDefaults
  ).permissionMode;
};

describe("a started session's permission mode", () => {
  test("defaults to auto, capped at the starting session's own mode", () => {
    expect(fromClient()).toBe("auto");
    expect(fromSession("full-access")).toBe("auto");
    expect(fromSession("auto")).toBe("auto");
    expect(fromSession("supervised")).toBe("supervised");
    expect(fromSession("plan")).toBe("plan");
  });

  test("a mode asked for is sent as asked, for the Engine to judge", () => {
    expect(fromSession("supervised", "full-access")).toBe("full-access");
  });
});

const session = (id: SessionId) =>
  DomainEvent.cases.SessionCreated.make({
    session: new AgentSession({
      id,
      workspaceId,
      harness: "codex",
      title: id,
      cwd: "/tmp",
      worktreeId: null,
      state: "idle",
      permissionMode: "supervised",
      model: null,
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: AT,
      updatedAt: AT,
    }),
  });

/** What each call did: `sent` when it reached the Engine, else the refusal's reason. */
const controlled = (calls: ReadonlyArray<readonly [SessionId, SessionControlInput]>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([session(ONE), session(TWO), session(LEAD), ...sweepingEvents()]),
      });

      const control = sessionControl(store, {
        dispatch: () => Effect.succeed({ sequence: null }),
      });

      return yield* Effect.forEach(calls, ([caller, input]) =>
        Effect.map(Effect.result(control(caller, input)), (result) =>
          Result.isSuccess(result)
            ? "sent"
            : String("reason" in result.failure && result.failure.reason)
        )
      );
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );

describe("a pair's worker of running paired Sweeps works alone", () => {
  test("it can't start a session, or message or stop its sibling's; the Lead still can", async () => {
    const [start, send, stop, lead] = await controlled([
      [TWO, { verb: "start", prompt: "Read SR-1's session and tell me what it found" }],
      [TWO, { verb: "send", sessionId: ONE, prompt: "What did you find?" }],
      [TWO, { verb: "stop", sessionId: ONE }],
      [LEAD, { verb: "send", sessionId: ONE, prompt: "Finish your Sweep." }],
    ]);

    for (const refused of [start, send, stop])
      expect(refused).toContain("works alone until SR settles");

    expect(lead).toBe("sent");
  });
});
