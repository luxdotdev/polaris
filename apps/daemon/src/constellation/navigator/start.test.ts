import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  CommandId,
  ConstellationSettings,
  DomainEvent,
  ModelId,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  Starter,
  type Turn,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { AT, C, CID, HOST, WS, task } from "../../engine/constellation.testing.ts";
import { runningStartedBy } from "../../engine/sessionGrantPolicy.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDefaultsPath, setDefaults } from "../defaults.ts";
import { ConstellationSessionEffects } from "../delivery/inputs.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { navigatorLeadId } from "./index.ts";

const user = { kind: "user" as const };

const NAV = SessionId.make("navigator");

const LEAD = navigatorLeadId(CID);

const navigator = { kind: "session" as const, sessionId: NAV };

const commandId = (id: string) => CommandId.make(id);

const seed = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: commandId("seed"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/repo",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/repo.worktrees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: new AgentSession({
            id: NAV,
            workspaceId: WS,
            harness: "claude",
            title: "Ship the importer",
            cwd: "/repo/checkout",
            worktreeId: null,
            state: "idle",
            permissionMode: "auto",
            model: ModelId.make("opus"),
            effort: "high",
            parentSessionId: null,
            forkedFromTurnId: null,
            harnessCursor: "navigator-cursor",
            turnCount: 4,
            contextUsage: null,
            lastError: null,
            createdAt: AT,
            updatedAt: AT,
          }),
        }),
      ]),
  });
});

const start = (patch: { brief?: string; operations?: ReadonlyArray<PlanOperation> } = {}) => {
  const base = {
    name: "Importer",
    workspaceId: WS,
    leadSessionId: NAV,
    settings: new ConstellationSettings({ navigator: true }),
  };

  return C.Plan.make({
    constellationId: CID,
    start: patch.brief === undefined ? base : { ...base, brief: patch.brief },
    operations: [...(patch.operations ?? [])],
  });
};

const setState = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: CID, action });

const layer = (file: string, ran: Array<Turn>) =>
  Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(file)),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationSessionEffects)({
        runTurn: (turn) => Effect.sync(() => void ran.push(turn)),
        canSteer: () => Effect.succeed(false),
        steer: () => Effect.void,
        retire: () => Effect.void,
        interrupt: () => Effect.void,
      })
    ),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: () =>
          Effect.succeed({
            attempts: [],
            newLeadSessionId: null,
            claimProbe: null,
            recordedChecks: [],
            leadBranch: "feature/importer",
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    )
  );

const withStore = async <A>(
  body: (
    run: <B, E>(effect: Effect.Effect<B, E, EventStore | Constellations>) => Promise<B>,
    ran: Array<Turn>,
    dir: string
  ) => Promise<A>
) => {
  const dir = newTempDir("navigator-start-");
  const ran: Array<Turn> = [];

  try {
    return await body(
      (effect) => Effect.runPromise(effect.pipe(Effect.provide(layer(join(dir, "s.sqlite"), ran)))),
      ran,
      dir
    );
  } finally {
    removeTempDir(dir);
  }
};

const rejected = <A, R>(
  effect: Effect.Effect<A, import("@polaris/protocol").ConstellationRejected, R>
) =>
  effect.pipe(
    Effect.flatMap(() => Effect.die("expected a refusal")),
    Effect.catchTag("ConstellationRejected", (error) =>
      Effect.succeed(error.findings.map((f) => f.code))
    )
  );

describe("plan start with a Navigator", () => {
  test("one commit holds the start, the attach, the new Lead and its first Turn", async () => {
    await withStore(async (run, ran) => {
      const lead = await run(
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;
          const store = yield* EventStore;
          const before = (yield* store.model).sequence;

          const result = yield* graphs.command(
            navigator,
            commandId("start"),
            start({ brief: "Build the CSV importer." })
          );

          const range = { after: before, upTo: (yield* store.model).sequence };

          // The Host stream carries the session's events, the graph's own stream the rest.
          const written = [
            ...(yield* store.readEvents({ ...range, sessionId: null })),
            ...(yield* store.readConstellationEvents({ ...range, constellationId: CID })),
          ];

          const turns = yield* store.readTurns({ sessionId: LEAD, beforeIndex: null, limit: null });

          // Everything the start wrote carries its command id: one commit, nothing beside it.
          expect(new Set(written.map((e) => e.commandId))).toEqual(new Set([commandId("start")]));
          const tags = new Set<string>(written.map((e) => e.event._tag));

          expect(
            ["SessionCreated", "TurnStarted", "ConstellationStarted", "NavigatorAttached"].filter(
              (tag) => !tags.has(tag)
            )
          ).toEqual([]);
          expect(turns.map((t) => [t.id, t.prompt, t.status])).toEqual([
            [`${LEAD}:brief`, "Build the CSV importer.", "working"],
          ]);
          expect(result.constellation?.leadSessionId).toBe(LEAD);
          expect(result.constellation?.navigatorSessionId).toBe(NAV);
          expect(result.constellation?.leadBranch).toBe("feature/importer");
          expect(result.next).toContain(`session ${LEAD}`);

          return (yield* store.model).sessions.get(LEAD)!.session;
        })
      );

      expect({
        harness: lead.harness,
        model: lead.model,
        effort: lead.effort,
        cwd: lead.cwd,
        permissionMode: lead.permissionMode,
        starter: lead.starter,
        harnessCursor: lead.harnessCursor,
      }).toEqual({
        harness: "claude",
        model: ModelId.make("opus"),
        effort: "high",
        cwd: "/repo/checkout",
        permissionMode: "auto",
        starter: Starter.cases.AgentSession.make({ sessionId: NAV }),
        harnessCursor: null,
      });
      expect(ran.map((t) => [t.sessionId, t.prompt])).toEqual([[LEAD, "Build the CSV importer."]]);

      // A restart re-folds the same graph, and a replayed start neither writes nor runs again.
      await run(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const graph = (yield* store.model).constellations.get(CID)!.graph;
          expect([graph.leadSessionId, graph.navigatorSessionId]).toEqual([LEAD, NAV]);
          const sequence = (yield* store.model).sequence;
          yield* (yield* Constellations).command(navigator, commandId("start"), start());
          expect((yield* store.model).sequence).toBe(sequence);
        })
      );
      expect(ran).toHaveLength(1);
    });
  });

  test("without a brief the Lead is pointed at its Navigator", async () => {
    await withStore(async (run) => {
      const prompt = await run(
        Effect.gen(function* () {
          yield* seed;
          yield* (yield* Constellations).command(user, commandId("start"), start());
          const store = yield* EventStore;

          return (yield* store.readTurns({ sessionId: LEAD, beforeIndex: null, limit: null }))[0]
            ?.prompt;
        })
      );

      expect(prompt).toContain('You are the Lead of the Constellation "Importer".');
      expect(prompt).toContain(`Your Navigator is the session "Ship the importer" (${NAV}).`);
      expect(prompt).toContain("asking your Navigator what to build");
    });
  });

  test.each([
    { name: "no settings", settings: undefined, on: true },
    { name: "settings that leave it unsaid", settings: { branchPrefix: "team" }, on: true },
    { name: "settings that turn it off", settings: { navigator: false }, on: false },
  ])("with the Host's toggle on, a start with $name has a Navigator: $on", async (c) => {
    await withStore(async (run, _ran, dir) => {
      const graph = await run(
        Effect.gen(function* () {
          yield* seed;
          yield* setDefaults(ConstellationSettings.make({ navigator: true }));
          const base = { name: "Importer", workspaceId: WS, leadSessionId: NAV };

          const result = yield* (yield* Constellations).command(
            user,
            commandId("start"),
            C.Plan.make({
              constellationId: CID,
              start:
                c.settings === undefined
                  ? base
                  : { ...base, settings: ConstellationSettings.make(c.settings) },
              operations: [],
            })
          );

          return result.constellation;
        }).pipe(Effect.provideService(ConstellationDefaultsPath, join(dir, "settings.json")))
      );

      expect([graph?.settings.navigator, graph?.leadSessionId, graph?.navigatorSessionId]).toEqual(
        c.on ? [true, LEAD, NAV] : [false, NAV, null]
      );
    });
  });

  test("graph operations in the Navigator's start are refused and nothing is written", async () => {
    await withStore(async (run) => {
      const outcome = await run(
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;

          const codes = yield* rejected(
            graphs.command(
              navigator,
              commandId("start"),
              start({ operations: [PlanOperation.cases.Add.make({ task: task() })] })
            )
          );

          const model = yield* (yield* EventStore).model;

          return { codes, graph: model.constellations.has(CID), lead: model.sessions.has(LEAD) };
        })
      );

      expect(outcome).toEqual({ codes: ["E-NAVIGATOR-GRAPH"], graph: false, lead: false });
    });
  });

  test("the Navigator reads status but the graph stays the Lead's", async () => {
    await withStore(async (run) => {
      const outcome = await run(
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;
          yield* graphs.command(navigator, commandId("start"), start());
          const status = yield* graphs.status(navigator, CID, true);

          const add = C.Plan.make({
            constellationId: CID,
            operations: [PlanOperation.cases.Add.make({ task: task() })],
          });

          const codes = yield* rejected(graphs.command(navigator, commandId("add"), add));

          const planned = yield* graphs.command(
            { kind: "session", sessionId: LEAD },
            commandId("lead-add"),
            add
          );

          return { read: status.constellation?.id, codes, tasks: planned.constellation?.tasks };
        })
      );

      expect(outcome.read).toBe(CID);
      expect(outcome.codes).toEqual(["E-AUTHORITY"]);
      expect(outcome.tasks).toHaveLength(1);
    });
  });

  test.each([
    { name: "every Task accepted or none planned", tasks: false, reason: "completed" },
    { name: "a live Task left unaccepted", tasks: true, reason: "canceled" },
  ] as const)("completing with $name releases the Navigator as $reason", async (c) => {
    await withStore(async (run) => {
      const outcome = await run(
        Effect.gen(function* () {
          yield* seed;
          const graphs = yield* Constellations;
          const store = yield* EventStore;
          yield* graphs.command(navigator, commandId("start"), start());

          if (c.tasks)
            yield* graphs.command(
              user,
              commandId("add"),
              C.Plan.make({
                constellationId: CID,
                operations: [PlanOperation.cases.Add.make({ task: task() })],
              })
            );
          yield* graphs.command(
            user,
            commandId("resume"),
            setState(SetConstellationStateAction.cases.Resume.make({}))
          );
          // The Lead runs under its Navigator: it takes none of the Navigator's start budget.
          const running = (yield* store.model).sessions.get(LEAD)?.session.state;
          const whileAttached = runningStartedBy(yield* store.model, NAV);

          const done = yield* graphs.command(
            user,
            commandId("complete"),
            setState(SetConstellationStateAction.cases.Complete.make({}))
          );

          yield* graphs.command(
            user,
            commandId("archive"),
            setState(SetConstellationStateAction.cases.Archive.make({}))
          );

          const events = yield* store.readConstellationEvents({
            constellationId: CID,
            after: 0,
            upTo: (yield* store.model).sequence,
          });

          return {
            running,
            whileAttached,
            afterRelease: runningStartedBy(yield* store.model, NAV),
            navigator: done.constellation?.navigatorSessionId,
            released: events.flatMap((e) =>
              Predicate.isTagged(e.event, "NavigatorReleased")
                ? [[e.event.sessionId, e.event.reason, e.commandId]]
                : []
            ),
          };
        })
      );

      expect(outcome).toEqual({
        running: "starting",
        whileAttached: 0,
        afterRelease: 1,
        navigator: null,
        released: [[NAV, c.reason, commandId("complete")]],
      });
    });
  });
});
