import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Command,
  DomainEvent,
  type PermissionMode,
  SessionId,
  SessionPlacement,
  TurnId,
} from "@polaris/protocol";
import { type Duration, Effect, Option, Stream } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/patch.ts";
import type { ReadModel } from "../../store/model.ts";
import { makeAcpDriver, type AcpOpenOptions } from "./AcpDriver.ts";
import { COPILOT, FX, type AcpHarness } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { fakeBinary, type FakeBinary } from "./testing/harness.ts";

const parent = SessionId.make("cap-parent");

const child = SessionId.make("cap-child");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ command, commandId: cid(), deviceLabel: "test" })
  );

const send = (sessionId = child) =>
  dispatch(Command.cases.SendTurn.make({ sessionId, prompt: "Check fixtures", attachments: [] }));

const WAIT_MS = 15_000;

const startSessions = Effect.fnUntraced(function* (harness: AcpHarness, mode: PermissionMode) {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const { workspaces } = yield* waitFor((m) => m.workspaces.size === 1, WAIT_MS);
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: parent,
      workspaceId: [...workspaces.values()][0]!.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: mode,
      model: null,
      effort: null,
      prompt: "Check the parser",
      attachments: [],
    })
  );

  const model = yield* waitFor(
    (m) => m.sessions.get(parent)?.turns[0]?.status === "working",
    WAIT_MS
  );

  const record = model.sessions.get(parent)!;

  const session = patchSession(record.session, {
    id: child,
    harness: harness.kind,
    title: "Check fixtures",
    state: "dormant",
    turnCount: 0,
    currentUserTurn: null,
    subagent: {
      parentSessionId: parent,
      parentTurnId: record.turns[0]!.id,
      name: "fixtures",
      background: true,
    },
  });

  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () => Effect.succeed([DomainEvent.cases.SessionCreated.make({ session })]),
  });
});

const withAgent = (
  harness: AcpHarness,
  scenario: Scenario,
  mode: PermissionMode,
  check: (fake: FakeBinary) => Effect.Effect<void, unknown, Engine | EventStore>,
  options: { readonly legacyModeTimeout?: Duration.Input } = {}
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* Effect.acquireRelease(
          Effect.sync(() => fakeBinary(scenario)),
          (f) => Effect.sync(f.remove)
        );

        const driver = yield* makeAcpDriver({
          harness,
          binaryPath: () => fake.binary,
          bridgeDir: fake.dir,
          legacyModeTimeout: options.legacyModeTimeout,
        });

        yield* startSessions(harness, mode).pipe(
          Effect.andThen(check(fake)),
          Effect.provide(
            engineLayer({
              filename: join(tempDir(), "state.sqlite"),
              fakes: makeFakes(),
              drivers: [makeFakeDriver("codex"), { ...makeFakeDriver(driver.kind), driver }],
            })
          )
        );
      })
    )
  );

const modeConfig = (currentValue: string) => ({
  id: "permission",
  name: "Permission",
  category: "mode",
  type: "select",
  currentValue,
  options: ["default", "auto", "plan", "ask"].map((value) => ({ name: value, value })),
});

const settled = (index: number, timeout = WAIT_MS) =>
  waitFor((model) => {
    const turn = model.sessions.get(child)?.turns[index];

    return turn !== undefined && turn.status !== "working";
  }, timeout);

const prompts = (fake: FakeBinary) =>
  fake.methods().filter((method) => method === "session/prompt");

const expectFailure = Effect.fnUntraced(function* (
  model: ReadModel,
  index: number,
  reason: string
) {
  expect(model.sessions.get(child)?.turns[index]?.status).toBe("failed");
  const store = yield* EventStore;
  const events = yield* store.readEvents({ sessionId: child, after: 0, upTo: model.sequence });

  const failure = events
    .map(({ event }) => event)
    .filter(DomainEvent.guards.SessionStateChanged)
    .at(-1);

  expect(failure?.reason).toContain(reason);
});

const expectModeRefusal = (model: ReadModel, index: number) =>
  expectFailure(model, index, "Choose a supported permission mode within the parent's cap");

const legacyModes = {
  modes: {
    currentModeId: "auto",
    availableModes: [
      { id: "auto", name: "Auto" },
      { id: "default", name: "Default" },
    ],
  },
};

const openingScenarios: ReadonlyArray<readonly [string, Scenario]> = [
  ["omits mode selection", {}],
  [
    "rejects mode selection",
    { setup: { configOptions: [modeConfig("auto")] }, refuseConfigValue: "default" },
  ],
  [
    "returns the looser mode",
    { setup: { configOptions: [modeConfig("auto")] }, staleConfigValue: "default" },
  ],
];

test.each(openingScenarios)(
  "an ACP Polaris Subagent cannot run when its Harness %s",
  (_name, scenario) =>
    withAgent(COPILOT, scenario, "supervised", (fake) =>
      Effect.gen(function* () {
        yield* send();
        const final = yield* settled(0);
        expect(prompts(fake)).toHaveLength(0);
        yield* expectModeRefusal(final, 0);
      })
    )
);

test("a capped legacy ACP mode waits for confirmation after the acknowledgement", () =>
  withAgent(COPILOT, { setup: legacyModes, legacyModeReportDelayMs: 100 }, "supervised", (fake) =>
    Effect.gen(function* () {
      yield* send();
      const final = yield* settled(0);
      expect(final.sessions.get(child)?.turns[0]?.status).toBe("completed");
      expect(prompts(fake)).toHaveLength(1);
    })
  ));

test(
  "a capped legacy ACP mode times out when the acknowledgement has no report",
  () =>
    withAgent(
      COPILOT,
      { setup: legacyModes },
      "supervised",
      (fake) =>
        Effect.gen(function* () {
          yield* send();
          const final = yield* settled(0);
          expect(prompts(fake)).toHaveLength(0);
          yield* expectModeRefusal(final, 0);
        }),
      { legacyModeTimeout: "50 millis" }
    ),
  60_000
);

test("a capped plan cannot run in a supervised native mode", () =>
  withAgent(
    COPILOT,
    {
      setup: {
        modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
      },
    },
    "plan",
    (fake) =>
      Effect.gen(function* () {
        yield* send();
        const final = yield* settled(0);
        expect(prompts(fake)).toHaveLength(0);
        yield* expectModeRefusal(final, 0);
      })
  ));

test("an ACP Polaris Subagent runs when its Harness reports the selected mode", () =>
  withAgent(COPILOT, { setup: { configOptions: [modeConfig("auto")] } }, "supervised", (fake) =>
    Effect.gen(function* () {
      yield* send();
      const final = yield* settled(0);
      expect(final.sessions.get(child)?.turns[0]?.status).toBe("completed");
      expect(prompts(fake)).toHaveLength(1);
    })
  ));

test("a capped live ACP session fails a mode change and refuses a Turn after a stale confirmation", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* Effect.acquireRelease(
          Effect.sync(() =>
            fakeBinary({
              setup: { configOptions: [modeConfig("auto")] },
              staleConfigValue: "default",
            })
          ),
          (f) => Effect.sync(f.remove)
        );

        const driver = yield* makeAcpDriver({
          harness: COPILOT,
          binaryPath: () => fake.binary,
          bridgeDir: fake.dir,
        });

        const options = {
          sessionId: child,
          cwd: fake.dir,
          permissionMode: "auto",
          model: null,
          effort: null,
          resumeCursor: null,
          requireNativePermissionMode: true,
        } satisfies AcpOpenOptions;

        const session = yield* driver.open(options);
        const change = yield* Effect.flip(session.setPermissionMode("supervised"));
        expect(change.message).toContain("did not confirm the supervised permission mode");

        const sendFailure = yield* Effect.flip(
          session.sendTurn({
            turnId: TurnId.make("blocked-turn"),
            prompt: "Check fixtures",
            attachments: [],
            model: null,
            effort: null,
          })
        );

        expect(sendFailure.message).toContain(
          "Choose a supported permission mode within the parent's cap"
        );
        expect(prompts(fake)).toHaveLength(0);
      })
    )
  ));

test.each(["refuseConfigValue", "staleConfigValue"] as const)(
  "tightening an ACP Polaris Subagent blocks subsequent Turns without confirmation (%s)",
  (response) =>
    withAgent(
      COPILOT,
      {
        setup: { configOptions: [modeConfig("auto")] },
        [response]: "default",
      },
      "auto",
      (fake) =>
        Effect.gen(function* () {
          yield* send();
          const first = yield* settled(0);
          expect(first.sessions.get(child)?.turns[0]?.status).toBe("completed");
          yield* dispatch(
            Command.cases.SetPermissionMode.make({
              sessionId: parent,
              permissionMode: "supervised",
            })
          );
          yield* send();
          const final = yield* settled(1);
          expect(prompts(fake)).toHaveLength(1);
          yield* expectModeRefusal(final, 1);
        })
    )
);

test("a capped ACP session does not use an old legacy report after config stops reporting mode", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* Effect.acquireRelease(
          Effect.sync(() =>
            fakeBinary({
              setup: {
                configOptions: [modeConfig("default")],
                modes: {
                  currentModeId: "default",
                  availableModes: [{ id: "default", name: "Default" }],
                },
              },
              prompts: [
                {
                  steps: [{ update: { sessionUpdate: "config_option_update", configOptions: [] } }],
                },
              ],
            })
          ),
          (f) => Effect.sync(f.remove)
        );

        const driver = yield* makeAcpDriver({
          harness: COPILOT,
          binaryPath: () => fake.binary,
          bridgeDir: fake.dir,
        });

        const options = {
          sessionId: child,
          cwd: fake.dir,
          permissionMode: "supervised",
          model: null,
          effort: null,
          resumeCursor: null,
          requireNativePermissionMode: true,
        } satisfies AcpOpenOptions;

        const session = yield* driver.open(options);
        const turn = { prompt: "Check fixtures", attachments: [], model: null, effort: null };
        yield* session.sendTurn({ ...turn, turnId: TurnId.make("first-turn") });
        yield* session.events.pipe(Stream.filter(HarnessEvent.$is("TurnEnded")), Stream.runHead);

        const refused = yield* Effect.flip(
          session.sendTurn({ ...turn, turnId: TurnId.make("unconfirmed-turn") })
        );

        expect(refused.message).toContain("did not confirm the supervised permission mode");
        expect(prompts(fake)).toHaveLength(1);
      })
    )
  ));

test("fx checks a Polaris Subagent's committed mode after collecting prompt retry guards", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* Effect.acquireRelease(
          Effect.sync(() => fakeBinary({ setup: { configOptions: [modeConfig("auto")] } })),
          (f) => Effect.sync(f.remove)
        );

        const driver = yield* makeAcpDriver({
          harness: { ...FX, configDir: () => fake.dir },
          binaryPath: () => fake.binary,
          bridgeDir: fake.dir,
        });

        const options = {
          sessionId: child,
          cwd: fake.dir,
          permissionMode: "auto",
          model: null,
          effort: null,
          resumeCursor: null,
          requireNativePermissionMode: true,
        } satisfies AcpOpenOptions;

        const session = yield* driver.open(options);
        let committed: PermissionMode = "auto";

        yield* session.sendTurn(
          {
            turnId: TurnId.make("racing-cap"),
            prompt: "Check fixtures",
            attachments: [],
            model: null,
            effort: null,
          },
          {
            retryGuard: Effect.sync(() => {
              committed = "supervised";

              return null;
            }),
            canDeliver: Effect.succeed(true),
            permissionMode: Effect.sync(() => committed),
            selectArgvMode: () => {},
            stopRequested: Effect.succeed(false),
            awaitStop: Effect.never,
          }
        );

        const ended = Option.getOrThrow(
          yield* session.events.pipe(Stream.filter(HarnessEvent.$is("TurnEnded")), Stream.runHead)
        );

        expect(ended.status).toBe("failed");
        expect(ended.error).toContain("did not confirm the supervised permission mode");
        expect(prompts(fake)).toHaveLength(0);
      })
    )
  ));

const staleFxResume = {
  initialize: {
    protocolVersion: 1,
    agentCapabilities: { sessionCapabilities: { resume: {} } },
  },
  setup: { configOptions: [modeConfig("auto")] },
} satisfies Scenario;

test("a live fx Subagent reports a failed Turn when its replacement reports the old mode", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* Effect.acquireRelease(
          Effect.sync(() => fakeBinary(staleFxResume)),
          (f) => Effect.sync(f.remove)
        );

        const driver = yield* makeAcpDriver({
          harness: { ...FX, configDir: () => fake.dir },
          binaryPath: () => fake.binary,
          bridgeDir: fake.dir,
        });

        const options = {
          sessionId: child,
          cwd: fake.dir,
          permissionMode: "auto",
          model: null,
          effort: null,
          resumeCursor: null,
          requireNativePermissionMode: true,
        } satisfies AcpOpenOptions;

        const session = yield* driver.open(options);
        const turnId = TurnId.make("stale-resume");
        yield* session.setPermissionMode("supervised");
        yield* session.sendTurn({
          turnId,
          prompt: "Check fixtures",
          attachments: [],
          model: null,
          effort: null,
        });

        const ended = Option.getOrThrow(
          yield* session.events.pipe(Stream.filter(HarnessEvent.$is("TurnEnded")), Stream.runHead)
        );

        expect(ended.turnId).toBe(turnId);
        expect(ended.status).toBe("failed");
        expect(ended.error).toContain("did not confirm the supervised permission mode");
        expect(fake.methods()).toContain("session/resume");
        expect(prompts(fake)).toHaveLength(0);
      })
    )
  ));

test("an argv mode change cannot send a Polaris Subagent Turn if resume reports the old mode", () =>
  withAgent(FX, staleFxResume, "auto", (fake) =>
    Effect.gen(function* () {
      yield* send();
      const first = yield* settled(0);
      expect(first.sessions.get(child)?.turns[0]?.status).toBe("completed");
      yield* dispatch(
        Command.cases.SetPermissionMode.make({ sessionId: parent, permissionMode: "supervised" })
      );
      yield* send();
      const final = yield* settled(1);
      expect(fake.methods()).toContain("session/resume");
      expect(prompts(fake)).toHaveLength(1);
      yield* expectModeRefusal(final, 1);
    })
  ));

const effortConfig = {
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: "low",
  options: ["low", "high"].map((value) => ({ name: value, value })),
};

// The send replaces its own connection first, so the refusal comes from another owner (ENG-1435).
test("an effort fx refuses after its argv reconnect fails the Subagent's Turn", () =>
  withAgent(
    FX,
    {
      ...staleFxResume,
      setup: { configOptions: [modeConfig("auto"), effortConfig] },
      refuseConfigValue: "high",
    },
    "auto",
    (fake) =>
      Effect.gen(function* () {
        yield* send();
        const first = yield* settled(0);
        expect(first.sessions.get(child)?.turns[0]?.status).toBe("completed");
        yield* dispatch(
          Command.cases.SetModel.make({ sessionId: child, model: "fx-2", effort: "high" })
        );
        yield* send();
        const final = yield* settled(1);

        expect(fake.methods()).toContain("session/resume");
        expect(prompts(fake)).toHaveLength(1);
        yield* expectFailure(final, 1, "rejected effort = high");
      })
  ));
