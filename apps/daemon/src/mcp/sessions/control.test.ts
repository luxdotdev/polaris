import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  Command,
  type CommandId,
  DomainEvent,
  type PermissionMode,
  type SessionId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Result, type Schema } from "effect";
import { ONE, sweepingEvents, TWO } from "../../constellation/sweeps/testing.ts";
import { AT, LEAD } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  safeSessionDefaults,
  sessionControl,
  type SessionControlInput,
  sessionStartCommand,
} from "./control.ts";
import { sessionControlTool } from "../tools/history.ts";
import { unavailableSessions } from "./index.ts";
import type { StartEngine } from "./start.ts";

const workspaceId = WorkspaceId.make("ws");

test("an MCP start keeps Daybreak on the requested Codex model", () => {
  const command = sessionStartCommand(
    { workspaceId, harness: "codex" },
    { prompt: "Work", model: "gpt-6-sol", daybreak: true },
    safeSessionDefaults
  );

  expect(command).toMatchObject({ model: "gpt-6-sol", daybreak: true });
});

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

describe("sessions send and stop act once per requestId (ENG-1236)", () => {
  /** Each call's text and the commands the fake Engine durably accepted. */
  const retried = (inputs: ReadonlyArray<typeof Schema.Json.Type>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const accepted: Array<{ commandId: CommandId; command: Command }> = [];

        yield* store.commit({
          commandId: null,
          decide: () => Effect.succeed([session(ONE), session(LEAD)]),
        });

        const engine: StartEngine = {
          dispatch: ({ commandId, command }) =>
            store.commit({ commandId, decide: () => Effect.succeed([]) }).pipe(
              Effect.tap(() => Effect.sync(() => void accepted.push({ commandId, command }))),
              Effect.orDie,
              Effect.as({ sequence: null })
            ),
        };

        const control = sessionControl(store, engine);

        // A fresh tool per call, as each HTTP call reads the catalog afresh.
        const texts = yield* Effect.forEach(inputs, (input) =>
          Effect.promise(() =>
            sessionControlTool(LEAD, { ...unavailableSessions, control }).call(input)
          ).pipe(Effect.map((result) => result.content.map((part) => part.text).join("\n")))
        );

        const receipts = yield* Effect.forEach(accepted, ({ commandId }) =>
          store.hasCommandReceipt(commandId)
        );

        return { texts, accepted, receipts };
      }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
    );

  test("a retry with the same requestId sends nothing again and says so", async () => {
    const send = { verb: "send", sessionId: ONE, prompt: "Finish up.", requestId: "r1" };
    const { texts, accepted } = await retried([send, send]);

    expect(accepted).toHaveLength(1);
    // The first answer says what happened and the call to make next (ENG-1237, M18).
    expect(texts[0]).toMatch(
      new RegExp(
        `^Session ${ONE}(: your message started a Turn| is busy \\(\\S+\\): your message is queued)[^\\n]*\\nNext: Read its reply with read_history \\{session: "${ONE}"\\}`
      )
    );
    expect(texts[1]).toContain("was already accepted for this request; nothing was sent again.");
  });

  test("another requestId, or a stop, acts on its own", async () => {
    const { accepted, receipts, texts } = await retried([
      { verb: "send", sessionId: ONE, prompt: "Finish up.", requestId: "r1" },
      { verb: "send", sessionId: ONE, prompt: "Finish up.", requestId: "r2" },
      { verb: "stop", sessionId: ONE, requestId: "r1" },
    ]);

    expect(texts.map((text) => text.split("\n")[0])).toEqual([
      `Session ${ONE}: your message started a Turn.`,
      `Session ${ONE}: your message started a Turn.`,
      `Session ${ONE}: stop sent; its Turn ends.`,
    ]);

    const send = Command.cases.SendTurn.make({
      sessionId: ONE,
      prompt: "Finish up.",
      attachments: [],
    });

    expect(accepted.map(({ command }) => command)).toEqual([
      send,
      send,
      Command.cases.Interrupt.make({ sessionId: ONE }),
    ]);
    expect(new Set(accepted.map(({ commandId }) => commandId)).size).toBe(3);
    expect(receipts).toEqual([true, true, true]);
  });
});
