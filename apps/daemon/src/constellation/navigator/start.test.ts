import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ConstellationSettings,
  HarnessSelection,
  ModelId,
  PlanOperation,
  SetConstellationStateAction,
  Starter,
  SessionId,
  SessionSubagent,
  TurnId,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { C, CID, WS, task } from "../../engine/constellation.testing.ts";
import { runningStartedBy } from "../../engine/sessionGrantPolicy.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDefaultsPath, setDefaults } from "../defaults.ts";
import { Constellations } from "../service.ts";
import {
  LEAD,
  NAV,
  commandId,
  navigator,
  rejected,
  seed,
  seedNavigator,
  setState,
  start,
  user,
  withStore,
} from "./navigator.testing.ts";

describe("plan start with a Navigator", () => {
  test.each([{ model: "daybreak-blue" }, { model: "gpt-6-sol", daybreak: true }])(
    "a Claude Navigator infers Codex for $model",
    async (choice) => {
      await withStore(async (run, ran) => {
        await run(
          Effect.gen(function* () {
            yield* seed;

            const settings = ConstellationSettings.make({
              navigator: true,
              navigatorLead: new HarnessSelection(choice),
            });

            yield* (yield* Constellations).command(
              user,
              commandId("start"),
              C.Plan.make({
                constellationId: CID,
                start: { name: "Importer", workspaceId: WS, leadSessionId: NAV, settings },
                operations: [],
              })
            );
            const model = yield* (yield* EventStore).model;
            expect(model.sessions.get(LEAD)?.session).toMatchObject({
              harness: "codex",
              model: "gpt-6-sol",
              daybreak: true,
            });
            expect(ran[0]).toMatchObject({ sessionId: LEAD, daybreak: true });
          })
        );
      });
    }
  );

  test("the Daemon won't start a Constellation with a Polaris Subagent as Navigator", async () => {
    await withStore(async (run, ran) => {
      await run(
        Effect.gen(function* () {
          yield* seedNavigator("claude", {
            subagent: SessionSubagent.make({
              parentSessionId: SessionId.make("parent"),
              parentTurnId: TurnId.make("parent-turn"),
              name: "importer",
              background: true,
            }),
          });
          const graphs = yield* Constellations;
          const store = yield* EventStore;

          for (const [index, caller] of [navigator, user].entries()) {
            const denied = yield* Effect.flip(
              graphs.command(
                caller,
                commandId(`start-${index}`),
                start({ brief: "Build the importer." })
              )
            );

            expect(denied.findings[0]).toMatchObject({ code: "E-SUBAGENT-DEPTH" });
          }

          const model = yield* store.model;
          expect([...model.sessions.keys()]).toEqual([NAV]);
          expect(model.constellations.has(CID)).toBe(false);
        })
      );
      expect(ran).toEqual([]);
    });
  });

  test.each([true, false])(
    "a Plan start on fx is refused with Navigator set to %s",
    async (navigatorOn) => {
      await withStore(async (run, ran) => {
        await run(
          Effect.gen(function* () {
            yield* seedNavigator("fx");
            const graphs = yield* Constellations;

            const command = C.Plan.make({
              constellationId: CID,
              start: {
                name: "Importer",
                workspaceId: WS,
                leadSessionId: NAV,
                settings: ConstellationSettings.make({ navigator: navigatorOn }),
              },
              operations: [],
            });

            const result = yield* Effect.flip(graphs.command(user, commandId("start"), command));

            expect(result.findings[0]?.code).toBe("E-HARNESS");
            expect(result.findings[0]?.fix).toContain("Codex");
            const model = yield* (yield* EventStore).model;
            expect(model.sessions.has(LEAD)).toBe(false);
            expect(model.constellations.has(CID)).toBe(false);
          })
        );
        expect(ran).toEqual([]);
      });
    }
  );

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
          expect(turns.map((t) => [String(t.id), t.status])).toEqual([
            [`${LEAD}:brief`, "working"],
          ]);
          expect(turns[0]?.prompt).toContain("Build the CSV importer.");
          expect(turns[0]?.prompt).toContain("Ask for user decisions with the Polaris ask tool.");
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
      expect(ran.map((t) => t.sessionId)).toEqual([LEAD]);
      expect(ran[0]?.prompt).toContain("Build the CSV importer.");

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
      expect(prompt).toContain("message your Navigator with to: navigator to ask what to build");
    });
  });

  test.each([
    { name: "no settings", host: true, settings: undefined, on: true },
    {
      name: "settings that leave it unsaid",
      host: true,
      settings: { branchPrefix: "team" },
      on: true,
    },
    { name: "settings that turn it off", host: true, settings: { navigator: false }, on: false },
    { name: "settings that turn it on", host: false, settings: { navigator: true }, on: true },
    {
      name: "settings that leave it unsaid",
      host: false,
      settings: { branchPrefix: "team" },
      on: false,
    },
  ])("with the Host's toggle $host, a start with $name has a Navigator: $on", async (c) => {
    await withStore(async (run, _ran, dir) => {
      const graph = await run(
        Effect.gen(function* () {
          yield* seed;
          yield* setDefaults(ConstellationSettings.make({ navigator: c.host }));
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
        c.on ? [true, LEAD, NAV] : [c.settings?.navigator, NAV, null]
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
    { name: "every Task accepted or none planned", tasks: false },
    { name: "a live Task left unaccepted", tasks: true },
  ] as const)("completing with $name releases the Navigator as completed", async (c) => {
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
        released: [[NAV, "completed", commandId("complete")]],
      });
    });
  });
});
