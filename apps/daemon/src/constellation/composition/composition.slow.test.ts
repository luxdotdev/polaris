import {
  type Attempt,
  CommandId,
  Command,
  Constellation,
  ConstellationSettings,
  DomainEvent,
  Task,
  Workspace,
  WorkerPlacement,
  WorktreeSetup,
  PlanOperation,
  SetConstellationStateAction,
  type SessionId,
  TurnId,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Latch, Option, Queue, Schema, Stream } from "effect";
import { expect, test as smoke } from "bun:test";
import { Engine } from "../../engine/Engine.ts";
import { C, CID, HOST, LEAD, WS, G, task } from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import { makeFakeDriver, completesTurns, type FakeDriver } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { makeRepo, removeTempDir } from "../../git/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { posixTest } from "../../platform/testing.ts";
import { patchSession } from "../../store/model.ts";
import { EventStore, LiveItem } from "../../store/EventStore.ts";
import { session } from "../delivery/testing.ts";
import { taskData } from "../data.ts";
import { ConstellationLiveness } from "../liveness.ts";
import { Constellations } from "../service.ts";
import { compositionOn, compositionResources, observeResume } from "./composition.testing.ts";

const test = posixTest(
  "setup commands here are POSIX shell lines; Windows runs setup under cmd.exe (ENG-318)"
);

const seedGraph = Effect.fnUntraced(function* (root: string) {
  const store = yield* EventStore;
  const at = new Date().toISOString();
  const lead = patchSession(session(LEAD), { cwd: root });
  yield* store
    .commit({
      commandId: CommandId.make("seed"),
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              name: "repo",
              path: root,
              isGitRepo: true,
              worktreeRoot: `${root}.worktrees`,
              hidden: false,
              registeredAt: at,
            }),
          }),
          ...decideSession(undefined, { type: "session.fork", session: lead }).events,
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: CID,
            revision: 0,
            constellation: new Constellation({
              id: CID,
              hostId: HOST,
              workspaceId: WS,
              leadSessionId: LEAD,
              name: "Build",
              state: "running",
              revision: 0,
              settings: ConstellationSettings.make({}),
              tasks: [new Task({ ...taskData(task()), revision: 0, canceled: false })],
              attempts: [],
              pendingNotifications: [],
              createdAt: at,
              updatedAt: at,
            }),
          }),
        ]),
    })
    .pipe(Effect.orDie);
});

const withRepo = async (run: (root: string) => Promise<void>) => {
  const root = await makeRepo({
    "README.md": "hello\n",
    ".gitignore": "*.sqlite*\nnode_modules/\n",
  });

  try {
    await run(root);
  } finally {
    removeTempDir(`${root}.worktrees`);
    removeTempDir(root);
  }
};

const controlledHarness = Effect.gen(function* () {
  const sends = yield* Queue.unbounded<SessionId>();

  const driver = makeFakeDriver("codex", {
    steer: true,
    onTurn: (input, harness) => {
      Queue.offerUnsafe(sends, harness.options.sessionId);

      return input.prompt.startsWith("Write a compact handover")
        ? completesTurns()(input)
        : [HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })];
    },
    onInterrupt: (harness) => [
      HarnessEvent.TurnEnded({
        turnId: harness.turns.at(-1)!.turnId,
        status: "interrupted",
        error: null,
      }),
    ],
  });

  return {
    driver,
    awaitSend: (sessionId: SessionId) =>
      Queue.take(sends).pipe(
        Effect.repeat({ until: (sent) => sent === sessionId }),
        Effect.timeout("10 seconds")
      ),
  };
});

const configure = Effect.fnUntraced(function* (command: string, id: string) {
  yield* (yield* Engine).dispatch({
    commandId: CommandId.make(id),
    deviceLabel: "test",
    command: Command.cases.SetWorktreeSetup.make({
      workspaceId: WS,
      setup: WorktreeSetup.cases.Command.make({ command }),
    }),
  });
});

const dispatch = Effect.fnUntraced(function* (id: string) {
  return yield* (yield* Constellations).command(
    { kind: "user" },
    CommandId.make(id),
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        {
          taskId: task().id,
          worker: WorkerPlacement.cases.New.make({
            hostId: HOST,
            selection: { serviceTier: "priority" },
          }),
        },
      ],
    })
  );
});

const assertFailedSetup = Effect.gen(function* () {
  yield* configure("printf setup-broken >&2; exit 7", "bad-setup");
  const rejected = yield* dispatch("dispatch-rejected").pipe(Effect.flip);
  expect(rejected.findings[0]?.code).toBe("E-SETUP");
  const model = yield* (yield* EventStore).model;
  const graph = model.constellations.get(CID)!.graph;
  expect(graph.revision).toBe(0);
  expect(graph.attempts).toHaveLength(0);
  const failed = [...model.sessions.values()].find(({ session }) => session.id !== LEAD)!;
  expect(failed.session.state).toBe("failed");
  expect(failed.session.worktreeSetup?.output).toBe("setup-broken");
  expect(failed.turns).toHaveLength(0);
});

const assertSetupBeforeAttempt = Effect.fnUntraced(function* (attempt: Attempt) {
  const store = yield* EventStore;

  const events = yield* store.readEvents({
    after: 0,
    upTo: (yield* store.model).sequence,
    sessionId: null,
    eventTypes: ["SessionSetupChanged", "AttemptStarted"],
    includeAllStreams: true,
  });

  expect(
    events.flatMap(({ event }) => {
      if (DomainEvent.guards.SessionSetupChanged(event) && event.sessionId === attempt.sessionId)
        return [event.setup.status];

      if (DomainEvent.guards.AttemptStarted(event) && event.attempt.id === attempt.id)
        return ["attempt"];

      return [];
    })
  ).toEqual(["running", "completed", "attempt"]);
});

const assertHarnessLiveness = Effect.fnUntraced(function* (attempt: Attempt, driver: FakeDriver) {
  const harness = driver.latest(attempt.sessionId)!;
  expect(harness.options.environment?.POLARIS_SESSION_ID).toBe(attempt.sessionId);
  expect(harness.options.constellations).toHaveLength(1);
  expect(harness.options.constellations![0]!.instructions).toContain("claim");
  expect(harness.turns[0]!.prompt).toContain("Build A");
  expect(harness.options.serviceTier).toBe("priority");
  expect(harness.turns[0]!.serviceTier).toBe("priority");
  const store = yield* EventStore;
  expect((yield* store.model).sessions.get(attempt.sessionId)!.turns[0]!.serviceTier).toBe(
    "priority"
  );
  const liveness = yield* ConstellationLiveness;
  const live = yield* liveness.subscribe(CID);
  harness.emit(HarnessEvent.ContextUsed({ usedTokens: 50, windowTokens: 100 }));

  const update = yield* live.pipe(
    Stream.filter((event) => event.liveness.contextPercent === 50),
    Stream.runHead,
    Effect.timeout("10 seconds")
  );

  expect(Option.getOrThrow(update).liveness.contextPercent).toBe(50);
  const facts = yield* liveness.read((yield* store.model).constellations.get(CID)!);
  expect(facts.get(attempt.id)?.contextPercent).toBe(50);

  const tool = harness.options.constellations![0]!.tools.find(
    (candidate) => candidate.name === "status"
  )!;

  expect((yield* Effect.promise(() => tool.call({}))).isError).not.toBe(true);
});

test(
  "production composition finishes setup and waits for the slot before launching the worker",
  () =>
    withRepo((root) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* controlledHarness;
          const entered = yield* Deferred.make<void>();
          const gate = Latch.makeUnsafe(false);

          const resources = compositionResources(() =>
            Effect.andThen(Deferred.succeed(entered, undefined), gate.await)
          );

          const layer = compositionOn(root, {
            driver: harness.driver,
            resources,
            seed: seedGraph(root),
          });

          yield* Effect.scoped(
            Effect.gen(function* () {
              const store = yield* EventStore;
              yield* assertFailedSetup;
              expect(harness.driver.sessions).toHaveLength(0);
              yield* configure("mkdir -p node_modules; printf setup-ready", "repair-setup");
              const dispatched = yield* dispatch("dispatch-fast");
              expect(dispatched.next).not.toContain("service tier");
              const attempt = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!;
              yield* Deferred.await(entered).pipe(Effect.timeout("10 seconds"));
              const record = (yield* store.model).sessions.get(attempt.sessionId)!;
              expect(record.session.worktreeSetup).toMatchObject({
                status: "completed",
                output: "setup-ready",
              });
              expect(record.session.worker).toEqual({ constellationId: CID });
              yield* assertSetupBeforeAttempt(attempt);
              expect(harness.driver.sessions).toHaveLength(0);
              expect(record.turns).toHaveLength(0);
              yield* Latch.open(gate);
              yield* harness.awaitSend(attempt.sessionId);
              yield* assertHarnessLiveness(attempt, harness.driver);
              yield* exerciseHandover(attempt, harness);
            })
          ).pipe(Effect.provide(layer));
        })
      )
    ),
  20_000
);

const exerciseHandover = Effect.fnUntraced(function* (
  attempt: Attempt,
  harness: Effect.Success<typeof controlledHarness>
) {
  const graphs = yield* Constellations;
  const store = yield* EventStore;
  const tokens = yield* McpTokens;
  yield* graphs.command(
    { kind: "user" },
    CommandId.make("gate-plan"),
    C.Plan.make({
      constellationId: CID,
      operations: [PlanOperation.cases.Add.make({ task: task(G, [], "gate") })],
    })
  );
  yield* graphs.command(
    { kind: "user" },
    CommandId.make("gate-start"),
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: G, worker: WorkerPlacement.cases.Existing.make({ sessionId: LEAD }) }],
    })
  );
  yield* harness.awaitSend(LEAD);
  const attachments = harness.driver.latest(LEAD)!.options.constellations!;
  expect(attachments).toHaveLength(2);
  const oldTokens = attachments.map((entry) => new URL(entry.url).pathname.split("/").at(-1)!);

  for (const token of oldTokens) expect(yield* tokens.authenticate(token)).not.toBeNull();
  const worker = harness.driver.latest(attempt.sessionId)!.options.constellations![0]!;
  const workerToken = new URL(worker.url).pathname.split("/").at(-1)!;
  yield* Effect.scoped(
    Effect.gen(function* () {
      const feed = yield* store.subscribe({
        filter: (item) =>
          LiveItem.$is("Event")(item) &&
          DomainEvent.guards.LeadChanged(item.envelope.event) &&
          item.envelope.event.constellationId === CID,
      });

      yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        CommandId.make("handover-real"),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.HandOver.make({
            summary: "",
            interrupt: false,
          }),
        })
      );
      yield* feed.pipe(Stream.runHead, Effect.timeout("10 seconds"));
      const graph = (yield* store.model).constellations.get(CID)!.graph;
      yield* harness.awaitSend(graph.leadSessionId);
      expect(graph.attempts.find((candidate) => candidate.taskId === G)!.state).toBe("lost");
      expect(graph.attempts[0]!.state).toBe("working");
      expect((yield* store.model).sessions.get(graph.leadSessionId)!.turns[0]!.prompt).toContain(
        "Gate G was in progress at handover: re-run it"
      );

      for (const token of oldTokens) expect(yield* tokens.authenticate(token)).toBeNull();
      expect(yield* tokens.authenticate(workerToken)).not.toBeNull();
    })
  );
});

const decodeCallResult = Schema.decodeUnknownSync(
  Schema.Struct({ result: Schema.Struct({ isError: Schema.optionalKey(Schema.Boolean) }) })
);

/** A tool call over HTTP, as a Harness holding the URL makes it. */
const callStatus = (url: string) =>
  Effect.promise(async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      }),
    });

    expect(response.status).toBe(200);

    return decodeCallResult(await response.json()).result;
  });

const interruptForUpgrade = Effect.fnUntraced(function* (attempt: Attempt) {
  yield* (yield* Engine).prepareForUpgrade;
  const { constellations } = yield* (yield* EventStore).model;
  const proof = constellations.get(CID)!.interruptions.get(attempt.id);
  expect(proof).toMatchObject({ eligible: true, turnId: TurnId.make(`${attempt.id}:start`) });

  return proof!.interruptionId;
});

smoke(
  "a worker's original MCP URL still answers after a scoped Daemon restart",
  () =>
    withRepo((root) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const harness = yield* controlledHarness;
          const driver = harness.driver;

          const { attempt, workerUrl, proof } = yield* Effect.gen(function* () {
            yield* dispatch("stable-url-dispatch");
            const store = yield* EventStore;
            const worker = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!;
            yield* harness.awaitSend(worker.sessionId);
            const url = driver.latest(worker.sessionId)!.options.constellations![0]!.url;
            expect((yield* callStatus(url)).isError).not.toBe(true);

            return { attempt: worker, workerUrl: url, proof: yield* interruptForUpgrade(worker) };
          }).pipe(Effect.provide(compositionOn(root, { driver, seed: seedGraph(root) })));

          const reopened = compositionOn(root, { driver });
          const second = yield* observeResume(attempt.id);
          yield* Effect.gen(function* () {
            yield* second.await;
            const worker = driver.latest(attempt.sessionId)!;
            expect(worker.turns.map(({ turnId, prompt }) => ({ turnId, prompt }))).toEqual([
              {
                turnId: TurnId.make(`${attempt.id}:start`),
                prompt: "The Daemon restarted; continue your Task",
              },
            ]);
            const store = yield* EventStore;

            const journal = yield* store.readConstellationEvents({
              constellationId: CID,
              after: 0,
              upTo: (yield* store.model).sequence,
            });

            const recoveries = journal
              .map(({ event }) => event)
              .filter(DomainEvent.guards.AttemptRecoveryContinued);

            expect(recoveries).toMatchObject([
              {
                attemptId: attempt.id,
                interruptionId: proof,
                turnId: TurnId.make(`${attempt.id}:start`),
              },
            ]);
            // Codex's app-server keeps the first URL (ENG-1078), including its original binding.
            expect((yield* callStatus(workerUrl)).isError).not.toBe(true);
            const reopenedUrl = worker.options.constellations![0]!.url;
            expect(new URL(reopenedUrl).origin).toBe(new URL(workerUrl).origin);
            expect(yield* interruptForUpgrade(attempt)).not.toBe(proof);
          }).pipe(Effect.provide(reopened.pipe(Layer.provide(second.layer))));

          const opens = driver.sessions.length;
          const third = yield* observeResume(attempt.id);
          yield* Effect.gen(function* () {
            yield* third.await;
            const model = yield* (yield* EventStore).model;
            expect(driver.sessions).toHaveLength(opens);
            expect(model.constellations.get(CID)!.recoveries.size).toBe(1);
            expect(model.sessions.get(attempt.sessionId)!.session.state).toBe("needs-you");
          }).pipe(Effect.provide(reopened.pipe(Layer.provide(third.layer))));
        })
      )
    ),
  20_000
);
