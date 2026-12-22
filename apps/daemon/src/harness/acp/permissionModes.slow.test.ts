import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, type PermissionMode } from "@polaris/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { toUnits } from "../../../../../packages/spec/scripts/replay.ts";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "../../engine/testing.ts";
import type { HarnessDriver } from "../HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { abstractEvent } from "../../verification/engine.reference.testing.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { COPILOT, FX, type AcpHarness } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { fakeBinary } from "./testing/harness.ts";

const sessionId = SessionId.make("s1");

const startId = cid("setup-s1");

const device = "mac";

const ask = {
  toolCall: { toolCallId: "shell", title: "Run tests", kind: "execute", status: "pending" },
  options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
};

const resume = {
  protocolVersion: 1,
  agentCapabilities: { sessionCapabilities: { resume: {} } },
};

const dispatch = (command: Command, commandId = cid()) =>
  Effect.flatMap(Engine, (engine) => engine.dispatch({ command, commandId, deviceLabel: device }));

const setMode = (permissionMode: PermissionMode) =>
  Command.cases.SetPermissionMode.make({ sessionId, permissionMode });

const onAgent = (harness: AcpHarness, scenario: Scenario) =>
  Effect.gen(function* () {
    const fake = yield* Effect.acquireRelease(
      Effect.sync(() => fakeBinary(scenario)),
      (value) => Effect.sync(value.remove)
    );

    const driver = yield* makeAcpDriver({
      harness,
      binaryPath: () => fake.binary,
      listCwd: fake.dir,
      bridgeDir: fake.dir,
    });

    return { fake, driver };
  });

const onEngine = (
  driver: HarnessDriver,
  settings: Pick<
    Parameters<typeof engineLayer>[0],
    "harnessStartTimeout" | "idleTimeout" | "wrapStore"
  > = {}
) =>
  Effect.provide(
    engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [{ ...makeFakeDriver(driver.kind), driver }],
      ...settings,
    })
  );

const WAIT_MS = 15_000;

const start = Effect.fnUntraced(function* (harness: AcpHarness, permissionMode: PermissionMode) {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const model = yield* waitFor((current) => current.workspaces.size > 0, WAIT_MS);

  const command = Command.cases.StartSession.make({
    sessionId,
    workspaceId: [...model.workspaces.keys()][0]!,
    harness: harness.kind,
    placement: SessionPlacement.cases.InPlace.make({}),
    permissionMode,
    model: null,
    effort: null,
    prompt: "first Turn",
    attachments: [],
  });

  yield* dispatch(command, startId);

  return command;
});

test(
  "an admitted tightening survives Client disconnect and its Engine trace replays as Stop",
  async () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { fake, driver } = yield* onAgent(FX, {
            prompts: [{ steps: [{ waitForCancel: true }] }],
          });

          const command = setMode("supervised");
          const id = cid();
          const admitted = yield* Deferred.make<void>();
          const finish = yield* Deferred.make<void>();

          yield* Effect.gen(function* () {
            const started = yield* start(FX, "full-access");

            yield* waitUntil(() => fake.methods().includes("session/prompt"), WAIT_MS);
            const caller = yield* Effect.forkChild(dispatch(command, id));

            yield* Deferred.await(admitted);
            yield* Fiber.interrupt(caller);
            yield* Deferred.succeed(finish, undefined);

            yield* waitFor(
              (model) => model.sessions.get(sessionId)?.session.permissionMode === "supervised",
              WAIT_MS
            );
            const retry = yield* dispatch(command, id);

            const stopped = yield* waitFor(
              (model) => model.sessions.get(sessionId)?.turns[0]?.status === "interrupted",
              WAIT_MS
            );

            expect(fake.methods()).toContain("session/cancel");

            const store = yield* EventStore;

            const log = (yield* store.readEvents({
              sessionId,
              after: 0,
              upTo: stopped.sequence,
            })).map(abstractEvent);

            const block = log.filter((event) => event.commandId === id);
            expect(block.map((event) => event.tag)).toEqual([
              "SessionPermissionModeChanged",
              "InterruptRequested",
            ]);
            expect(block[1]?.turnId).toBe(stopped.sessions.get(sessionId)?.turns[0]?.id);
            expect(Number(retry.sequence)).toBe(block[1]?.seq ?? -1);

            const trace = {
              log,
              commands: {
                [startId]: { device, command: started },
                [id]: { device, command },
              },
              restarts: [],
            };

            const stop = toUnits(trace).units.find(
              (unit) => unit.label === `${id} SetPermissionMode`
            );

            expect(stop?.actions).toContain(`clientSends("mac", "${id}", Interrupt("s1"))`);

            const traceDir = process.env.POLARIS_TRACE_DIR;

            if (traceDir !== undefined) {
              mkdirSync(traceDir, { recursive: true });
              writeFileSync(join(traceDir, "engine-fx-tightening.json"), JSON.stringify(trace));
            }
          }).pipe(
            Effect.ensuring(Deferred.succeed(finish, undefined)),
            onEngine(driver, {
              wrapStore: (store) => ({
                ...store,
                commit: (options) =>
                  options.commandId !== id
                    ? store.commit(options)
                    : store.commit({
                        ...options,
                        decide: (model) =>
                          Deferred.succeed(admitted, undefined).pipe(
                            Effect.andThen(Deferred.await(finish)),
                            Effect.andThen(options.decide(model))
                          ),
                      }),
              }),
            })
          );
        })
      )
    ),
  20_000
);

test.each([FX, COPILOT])(
  "$kind answers from the committed mode while the SetPermissionMode reactor is waiting",
  async (harness) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gate = join(tempDir(), "ask");

          const { fake, driver } = yield* onAgent(harness, {
            prompts: [{ steps: [{ waitForFile: gate }, { permission: ask }] }],
          });

          const appliedAuto = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const tightened = cid();

          const observedDriver: HarnessDriver = {
            ...driver,
            open: (options) =>
              driver.open(options).pipe(
                Effect.map((opened) => ({
                  ...opened,
                  setPermissionMode: (mode) =>
                    opened
                      .setPermissionMode(mode)
                      .pipe(
                        Effect.tap(() =>
                          mode === "auto" ? Deferred.succeed(appliedAuto, undefined) : Effect.void
                        )
                      ),
                }))
              ),
          };

          yield* Effect.gen(function* () {
            yield* start(harness, "supervised");
            yield* waitUntil(() => fake.methods().includes("session/prompt"), WAIT_MS);
            yield* dispatch(setMode("auto"));
            yield* Deferred.await(appliedAuto);
            const caller = yield* Effect.forkChild(dispatch(setMode("supervised"), tightened));

            yield* waitFor(
              (model) => model.sessions.get(sessionId)?.session.permissionMode === "supervised",
              WAIT_MS
            );
            writeFileSync(gate, "");

            const answered = (yield* waitFor((model) => {
              const record = model.sessions.get(sessionId);

              return (record?.pending.size ?? 0) > 0 || record?.turns[0]?.endedAt != null;
            }, WAIT_MS)).sessions.get(sessionId);

            expect(answered?.pending.size).toBe(1);
            expect(answered?.turns[0]?.interruptRequestedAt ?? null).toBeNull();
            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(caller);
            yield* dispatch(Command.cases.Interrupt.make({ sessionId }));
            yield* waitFor(
              (model) => model.sessions.get(sessionId)?.turns[0]?.endedAt != null,
              WAIT_MS,
              "the test permission request is cancelled"
            );
            expect(fake.methods()).toContain("session/cancel");
          }).pipe(
            Effect.ensuring(Deferred.succeed(release, undefined)),
            onEngine(observedDriver, {
              wrapStore: (store) => ({
                ...store,
                commit: (options) =>
                  store
                    .commit(options)
                    .pipe(
                      Effect.tap(() =>
                        options.commandId === tightened ? Deferred.await(release) : Effect.void
                      )
                    ),
              }),
            })
          );
        })
      )
    ),
  20_000
);

test.each(["Dormant reopen", "settings replacement"] as const)(
  "reducing a deferred loosening preserves fx resume (%s)",
  async (path) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const gate = join(tempDir(), "resume");
          const { fake, driver } = yield* onAgent(FX, { resumeGate: gate, initialize: resume });
          const dormant = path === "Dormant reopen";

          yield* Effect.gen(function* () {
            yield* start(FX, "supervised");
            yield* waitFor(
              (model) => model.sessions.get(sessionId)?.turns[0]?.status === "completed",
              WAIT_MS
            );

            if (dormant)
              yield* waitFor(
                (model) => model.sessions.get(sessionId)?.session.state === "dormant",
                WAIT_MS
              );
            else
              yield* dispatch(
                Command.cases.SetModel.make({ sessionId, model: "smart", effort: null })
              );

            yield* dispatch(
              Command.cases.SendTurn.make({ sessionId, prompt: "resume", attachments: [] })
            );
            yield* waitUntil(() => fake.methods().includes("session/resume"), WAIT_MS);
            yield* dispatch(setMode("full-access"));
            yield* dispatch(setMode("auto"));
            const current = yield* EventStore;
            const turn = (yield* current.model).sessions.get(sessionId)?.turns[1];

            expect(turn?.status).toBe("working");
            expect(turn?.interruptRequestedAt ?? null).toBeNull();
            writeFileSync(gate, "");
            yield* waitFor(
              (model) => model.sessions.get(sessionId)?.turns[1]?.status === "completed",
              WAIT_MS
            );
            expect(fake.methods().filter((method) => method === "session/prompt")).toHaveLength(2);
          }).pipe(onEngine(driver, dormant ? { idleTimeout: "30 millis" } : {}));
        })
      )
    ),
  20_000
);

test(
  "tightening fx during its first session/new ends the Turn Interrupted before the prompt",
  async () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { fake, driver } = yield* onAgent(FX, {
            newSessionGate: join(tempDir(), "new-session"),
          });

          yield* Effect.gen(function* () {
            yield* start(FX, "full-access");
            yield* waitUntil(() => fake.methods().includes("session/new"), WAIT_MS);
            yield* dispatch(setMode("supervised"));

            const model = yield* waitFor(
              (m) => m.sessions.get(sessionId)?.turns[0]?.endedAt != null,
              WAIT_MS
            );

            const record = model.sessions.get(sessionId);

            expect(record?.turns[0]?.status).toBe("interrupted");
            expect(record?.turns[0]?.interruptRequestedAt).toBeString();
            expect(record?.session.state).toBe("dormant");
            expect(fake.methods()).not.toContain("session/prompt");
          }).pipe(onEngine(driver));
        })
      )
    ),
  20_000
);
