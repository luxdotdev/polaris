/**
 * Regression tests for V-368 (ENG-1416): a running pair's Subagent at any chain depth is confined
 * on every non-Vulnerability surface, and an unfollowable Subagent chain fails closed.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  AttemptId,
  Claim,
  CommandId,
  type ConstellationCommand,
  ConstellationEvent,
  ConstellationSettings,
  DomainEvent,
  PlanOperation,
  SessionId,
  TaskDefinition,
  TaskId,
  TurnId,
  TurnItem,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Schema } from "effect";
import { DataSourceAccess } from "../../data/access.ts";
import { approvalLayer } from "../../data/approvals.testing.ts";
import { daemonSources } from "../../data/daemonSources.ts";
import { DataQueries, DataSources } from "../../data/index.ts";
import { QueryLog } from "../../data/queryLog.ts";
import { sources as makeDataSources } from "../../data/sources.ts";
import { DeveloperModeState } from "../../developerMode/service.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  AT,
  C,
  CID,
  HOST,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
} from "../../engine/constellation.testing.ts";
import { McpBinding } from "../../mcp/binding.ts";
import { attachInspectionTools, inspectionTools } from "../../mcp/inspection/catalog.ts";
import { sessionDataTools } from "../../mcp/sessions/data.ts";
import { history } from "../../mcp/sessions/history.ts";
import { unavailableSessions } from "../../mcp/sessions/index.ts";
import { heldFromPairs } from "../../mcp/sessions/pairs.ts";
import { sessionTraceTools } from "../../mcp/sessions/traces.ts";
import { fakeCommands } from "../../mcp/testing.ts";
import { dataTools } from "../../mcp/tools/data.ts";
import { historyTools } from "../../mcp/tools/history.ts";
import { idempotency } from "../../mcp/tools/idempotency.ts";
import { constellationTools } from "../../mcp/tools/index.ts";
import type { BoundTool } from "../../mcp/tools/shared.ts";
import { traceTools } from "../../mcp/tools/traces.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { fileSecrets } from "../../secrets/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { TraceSessions } from "../../traces/index.ts";
import { developerMode, makeTestDeveloperMode } from "../../traces/self/testing.ts";
import { finish, send, signal } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { ConstellationOwner, ConstellationRuntime } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { crossBookAccess, visibilitySession } from "./crossBook.ts";
import { loopedReview } from "./loop.testing.ts";
import { NEW, ONE, SR, SR1, SR2, TWO, review } from "./testing.ts";
import { traceStoreWithSelfSpan } from "./traceConfinement.testing.ts";
import { hostRecordsHeld, pairingVisibility } from "./visibility.ts";

const ROOT = "/code";

const SUB = SessionId.make("pair-one-subagent");

const SUB_SUB = SessionId.make("pair-one-subagent-subagent");

const DEEP_CHAIN = Array.from({ length: 8 }, (_, i) => SessionId.make(`pair-deep-${i}`));

const DEEP_PAIR = DEEP_CHAIN[0]!;

const LEAD_SUB = SessionId.make("lead-subagent");

const STRANGER = SessionId.make("stranger-session");

const ORPHAN = SessionId.make("orphan-subagent");

const LOOP_A = SessionId.make("loop-subagent-a");

const LOOP_B = SessionId.make("loop-subagent-b");

const TOO_DEEP_CHAIN = Array.from({ length: 10 }, (_, i) => SessionId.make(`too-deep-${i}`));

const TOO_DEEP = TOO_DEEP_CHAIN[0]!;

const GHOST = SessionId.make("not-on-this-host");

const DEPENDENT = TaskId.make("D");

const SIBLING_TURN_SECRET = "SIBLING_PAIR_FINDING_TOKEN";

const LEAD_TURN_SECRET = "LEAD_STATUS_QUOTING_TWO";

const SIBLING_DB_SECRET = "SIBLING_DAEMON_DB_SECRET";

const SIBLING_LOG_SECRET = "SIBLING_DAEMON_LOG_SECRET";

const DESKTOP_MARKER = "WORKER_DESKTOP_FIXTURE";

const SIBLING_SPAN_NAME = "sibling.pair.secret.span";

const SIBLING_CLAIM_SECRET = "SIBLING_CLAIM_SECRET";

const SIBLING_LOGBOOK_SECRET = "SIBLING_LOGBOOK_SECRET";

const PAIR_SUBAGENTS: ReadonlyArray<readonly [string, SessionId]> = [
  ["depth-1 Subagent of running pair", SUB],
  ["depth-2 Subagent of running pair", SUB_SUB],
  ["depth-8 Subagent of running pair", DEEP_PAIR],
];

const UNFOLLOWABLE_CALLERS: ReadonlyArray<readonly [string, SessionId]> = [
  ["orphan Subagent (missing parent)", ORPHAN],
  ["cyclic Subagent chain", LOOP_A],
  ["over-depth (>8) Subagent chain", TOO_DEEP],
];

const CONFINED_CALLERS: ReadonlyArray<readonly [string, SessionId]> = [
  ...PAIR_SUBAGENTS,
  ...UNFOLLOWABLE_CALLERS,
];

const OPEN_CALLERS: ReadonlyArray<readonly [string, SessionId]> = [
  ["Lead", LEAD],
  ["Lead Subagent", LEAD_SUB],
];

const plainSession = (id: SessionId, cwd = ROOT) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "claude",
    title: id,
    cwd,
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
  });

const subagentSession = (id: SessionId, parent: SessionId, cwd = ROOT) =>
  Schema.decodeSync(AgentSession)({
    ...Schema.encodeSync(AgentSession)(plainSession(id, cwd)),
    subagent: {
      parentSessionId: parent,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });

const allSessionEvents = (cwd = ROOT): ReadonlyArray<DomainEvent> => [
  ...[LEAD, ONE, TWO, STRANGER].map((id) =>
    DomainEvent.cases.SessionCreated.make({ session: plainSession(id, cwd) })
  ),
  DomainEvent.cases.SessionCreated.make({ session: subagentSession(SUB, ONE, cwd) }),
  DomainEvent.cases.SessionCreated.make({ session: subagentSession(SUB_SUB, SUB, cwd) }),
  ...DEEP_CHAIN.map((id, i) =>
    DomainEvent.cases.SessionCreated.make({
      session: subagentSession(id, DEEP_CHAIN[i + 1] ?? ONE, cwd),
    })
  ),
  DomainEvent.cases.SessionCreated.make({ session: subagentSession(LEAD_SUB, LEAD, cwd) }),
  DomainEvent.cases.SessionCreated.make({
    session: subagentSession(ORPHAN, SessionId.make("gone-parent"), cwd),
  }),
  DomainEvent.cases.SessionCreated.make({ session: subagentSession(LOOP_A, LOOP_B, cwd) }),
  DomainEvent.cases.SessionCreated.make({ session: subagentSession(LOOP_B, LOOP_A, cwd) }),
  ...TOO_DEEP_CHAIN.map((id, i) =>
    DomainEvent.cases.SessionCreated.make({
      session: subagentSession(id, TOO_DEEP_CHAIN[i + 1] ?? LEAD, cwd),
    })
  ),
];

const workspaceEvent = (path = ROOT) =>
  DomainEvent.cases.WorkspaceRegistered.make({
    workspace: new Workspace({
      id: WS,
      path,
      name: "Repo",
      isGitRepo: false,
      worktreeRoot: "/tmp",
      hidden: false,
      registeredAt: AT,
    }),
  });

const runningReviewEvents = (dependentWorker?: SessionId): ReadonlyArray<DomainEvent> => {
  const plan = decideConstellation(
    undefined,
    C.Plan.make({
      constellationId: CID,
      start: {
        name: "Build",
        workspaceId: WS,
        leadSessionId: LEAD,
        settings: new ConstellationSettings({}),
      },
      operations: [
        PlanOperation.cases.Add.make({ task: review() }),
        ...(dependentWorker === undefined
          ? []
          : [
              PlanOperation.cases.Add.make({
                task: new TaskDefinition({
                  id: DEPENDENT,
                  title: "After review",
                  kind: "task",
                  area: ["apps/api"],
                  brief: "Follow up",
                  criteria: ["Done"],
                  deps: [SR2],
                }),
              }),
            ]),
      ],
    }),
    ctx()
  );

  if (plan.rejection !== null) throw new Error(JSON.stringify(plan.rejection.findings));
  const afterPlan = foldDecision(undefined, plan.events);

  const dispatched = decideConstellation(
    afterPlan,
    C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR, worker: NEW }] }),
    ctx({ attempts: [draft(SR1, "w1", ONE), draft(SR2, "w2", TWO)] })
  );

  if (dispatched.rejection !== null) throw new Error(JSON.stringify(dispatched.rejection.findings));
  const afterDispatch = foldDecision(afterPlan, dispatched.events);

  const siblingNote = decideConstellation(
    afterDispatch,
    C.Note.make({ constellationId: CID, taskId: SR2, text: SIBLING_LOGBOOK_SECRET }),
    ctx({ binding: { kind: "session", sessionId: TWO } })
  );

  if (siblingNote.rejection !== null)
    throw new Error(JSON.stringify(siblingNote.rejection.findings));
  const afterNote = foldDecision(afterDispatch, siblingNote.events);

  const claim = new Claim({
    branch: "polaris/SR-2",
    head: "head",
    commits: [],
    receipts: [],
    notDone: [],
    followups: [],
    questions: [],
    outsideArea: [],
    decisions: [],
    summary: SIBLING_CLAIM_SECRET,
  });

  const siblingClaim = decideConstellation(
    afterNote,
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: AttemptId.make("w2"),
      claim,
    }),
    ctx({
      binding: { kind: "session", sessionId: TWO },
      claimProbe: { dirtyPaths: [], branch: claim.branch, head: claim.head },
    })
  );

  if (siblingClaim.rejection !== null)
    throw new Error(JSON.stringify(siblingClaim.rejection.findings));

  const extra: ReadonlyArray<DomainEvent> =
    dependentWorker === undefined
      ? []
      : [
          ConstellationEvent.cases.AttemptStarted.make({
            constellationId: CID,
            revision: foldDecision(afterNote, siblingClaim.events).graph.revision + 1,
            attempt: draft(DEPENDENT, "d1", dependentWorker),
          }),
        ];

  return [
    ...plan.events,
    ...dispatched.events,
    ...siblingNote.events,
    ...siblingClaim.events,
    ...extra,
  ];
};

const callTool = async (tools: ReadonlyArray<BoundTool>, name: string, input: Schema.Json) => {
  const tool = tools.find((entry) => entry.name === name);

  if (tool === undefined) throw new Error(`Missing tool ${name}`);

  return await tool.call(input);
};

const replyText = (result: { readonly content: ReadonlyArray<{ readonly text?: string }> }) =>
  result.content.map((part) => part.text ?? "").join("\n");

const recordReply = Effect.fnUntraced(function* (
  sessionId: SessionId,
  prompt: string,
  replyTextBody: string
) {
  const store = yield* EventStore;

  const { session } = (yield* store.model).sessions.get(sessionId)!;
  const turn = newTurn(session, prompt, AT, `history-${sessionId}`);

  yield* signal(sessionId, { type: "turn.send", turn });

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId,
          turnId: turn.id,
          item: TurnItem.cases.AssistantMessage.make({
            id: `${turn.id}-msg`,
            text: replyTextBody,
            startedAt: null,
          }),
          subagentId: null,
        }),
      ]),
  });

  yield* finish(sessionId, "completed", "2026-10-01T00:00:01.000Z");
});

const modelAt = (events: ReadonlyArray<DomainEvent>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () => Effect.succeed([workspaceEvent(), ...allSessionEvents(), ...events]),
      });

      return yield* store.model;
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );

describe("V-368 S-250 reproduction: pairingVisibility and hostRecordsHeld", () => {
  test("running pair Subagents at any depth inherit confinement, unfollowable chains fail closed, and user/Lead/plain pair stay unchanged", async () => {
    const { events, firstDispatch } = loopedReview(2);
    const running = await modelAt(events.slice(0, firstDispatch));
    const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));
    const settled = await modelAt(events.slice(0, advance));

    // Exact S-250 reproduction on depth 1, 2, and 8 Subagents of pair ONE.
    for (const [, caller] of PAIR_SUBAGENTS) {
      const vis = pairingVisibility(running, caller);

      expect({
        crossBookAccess: crossBookAccess(running, caller)._tag,
        visibilitySession: visibilitySession(running, caller),
        sides: vis.sides.length,
        hidesSelf: vis.hidesSession(caller),
        hidesOwnPair: vis.hidesSession(ONE),
        hidesSiblingSessionTWO: vis.hidesSession(TWO),
        hidesLeadSession: vis.hidesSession(LEAD),
        hidesOwnTaskSR1: vis.hidesTask(CID, SR1),
        hidesSiblingTaskSR2: vis.hidesTask(CID, SR2),
        hidesAgreementSR: vis.hidesAgreement(CID, SR),
        held: hostRecordsHeld(running, caller, "Polaris's own traces") !== null,
      }).toEqual({
        crossBookAccess: "Confined",
        visibilitySession: ONE,
        sides: 1,
        hidesSelf: false,
        hidesOwnPair: false,
        hidesSiblingSessionTWO: true,
        hidesLeadSession: true,
        hidesOwnTaskSR1: false,
        hidesSiblingTaskSR2: true,
        hidesAgreementSR: true,
        held: true,
      });
    }

    // Unfollowable chains (missing parent, cycle, >8 links, ghost) fail closed on every running Round.
    for (const caller of [ORPHAN, LOOP_A, TOO_DEEP, GHOST]) {
      const vis = pairingVisibility(running, caller);

      expect({
        sides: vis.sides.length,
        hidesSelf: vis.hidesSession(caller),
        hidesONE: vis.hidesSession(ONE),
        hidesTWO: vis.hidesSession(TWO),
        hidesLEAD: vis.hidesSession(LEAD),
        hidesSR1: vis.hidesTask(CID, SR1),
        hidesSR2: vis.hidesTask(CID, SR2),
        hidesAgreement: vis.hidesAgreement(CID, SR),
        held: hostRecordsHeld(running, caller, "Polaris's own traces") !== null,
      }).toEqual({
        sides: 1,
        hidesSelf: false,
        hidesONE: true,
        hidesTWO: true,
        hidesLEAD: true,
        hidesSR1: true,
        hidesSR2: true,
        hidesAgreement: true,
        held: true,
      });
    }

    // User, Lead, Lead's Subagent, and unrelated session stay open; plain pair ONE unchanged.
    for (const caller of [null, LEAD, LEAD_SUB, STRANGER]) {
      const vis = pairingVisibility(running, caller);

      expect({
        sides: vis.sides.length,
        hidesSR1: vis.hidesTask(CID, SR1),
        hidesSR2: vis.hidesTask(CID, SR2),
        hidesTWO: vis.hidesSession(TWO),
        held: caller === null ? null : hostRecordsHeld(running, caller, "traces"),
      }).toEqual({
        sides: 0,
        hidesSR1: false,
        hidesSR2: false,
        hidesTWO: false,
        held: null,
      });
    }

    const plainPair = pairingVisibility(running, ONE);

    expect({
      sides: plainPair.sides.length,
      hidesSR1: plainPair.hidesTask(CID, SR1),
      hidesSR2: plainPair.hidesTask(CID, SR2),
      hidesONE: plainPair.hidesSession(ONE),
      hidesTWO: plainPair.hidesSession(TWO),
      held: hostRecordsHeld(running, ONE, "traces") !== null,
    }).toEqual({
      sides: 1,
      hidesSR1: false,
      hidesSR2: true,
      hidesONE: false,
      hidesTWO: true,
      held: true,
    });

    // Once settled, no Round is running so neither Subagents nor unfollowable chains are held.
    for (const caller of [ONE, SUB, SUB_SUB, DEEP_PAIR, ORPHAN, LOOP_A, TOO_DEEP, GHOST]) {
      expect(pairingVisibility(settled, caller).sides).toHaveLength(0);
      expect(hostRecordsHeld(settled, caller, "traces")).toBeNull();
    }
  });
});

describe("Surface family 1: history and sessions", () => {
  test("confined Subagents and unfollowable chains cannot list, search, or read sibling or Lead history; Lead and Lead Subagent still can", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([workspaceEvent(), ...allSessionEvents(), ...runningReviewEvents()]),
        });
        yield* recordReply(TWO, "Sweep apps/api", SIBLING_TURN_SECRET);
        yield* recordReply(LEAD, "Check status", LEAD_TURN_SECRET);

        const sessions = { ...unavailableSessions, ...history(store) };

        const probes = [
          [TWO, SIBLING_TURN_SECRET],
          [LEAD, LEAD_TURN_SECRET],
        ] as const;

        const as = (caller: SessionId) => {
          const tools = historyTools(caller, sessions, idempotency());

          return (name: string, input: Schema.Json) =>
            Effect.promise(() => callTool(tools, name, input));
        };

        for (const [, caller] of CONFINED_CALLERS) {
          const call = as(caller);
          const listed = yield* call("sessions", {});

          expect(listed.isError).not.toBe(true);

          for (const [target, secret] of probes) {
            expect(replyText(listed)).not.toContain(target);

            const searched = yield* call("search_history", { scope: "workspace", query: secret });

            expect(searched.isError).not.toBe(true);
            expect(replyText(searched)).toStartWith(`No matches for "${secret}"`);
            expect(replyText(searched)).not.toContain(target);

            const read = yield* call("read_history", { session: target });

            expect(read.isError).toBe(true);
            expect(replyText(read)).toContain("E-SWEEP-INDEPENDENT");
            expect(replyText(read)).not.toContain(secret);
          }
        }

        for (const [, caller] of OPEN_CALLERS) {
          const call = as(caller);
          const listed = yield* call("sessions", {});

          expect(listed.isError).not.toBe(true);

          for (const [target, secret] of probes) {
            expect(replyText(listed)).toContain(`- ${target} `);

            const searched = yield* call("search_history", { scope: "workspace", query: secret });

            expect(searched.isError).not.toBe(true);
            expect(replyText(searched)).toContain(`- ${target} `);

            const read = yield* call("read_history", { session: target });

            expect(read.isError).not.toBe(true);
            expect(replyText(read)).toContain(secret);
          }
        }
      }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
    );
  });
});

describe("Surface family 2: data query and describe on Daemon Sources", () => {
  test("confined Subagents and unfollowable chains are refused Daemon Source query and describe; Lead and Lead Subagent still read", async () => {
    const root = newTempDir("v368-data-", { short: true });
    const home = join(root, "home");
    const checkout = join(root, "checkout");
    mkdirSync(home);
    mkdirSync(checkout);

    const db = new Database(join(home, "state.sqlite"), { create: true });
    db.exec("CREATE TABLE findings (id INTEGER PRIMARY KEY, body TEXT)");
    db.exec(`INSERT INTO findings (body) VALUES ('${SIBLING_DB_SECRET}')`);
    db.close();

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const mode = yield* makeTestDeveloperMode(
              developerMode({ stored: true, polarisWorkspaceId: WS })
            );

            const dataSources = Layer.effect(
              DataSources,
              Effect.gen(function* () {
                const access = yield* DataSourceAccess;
                const state = yield* Effect.provide(Effect.service(DeveloperModeState), mode.layer);

                return yield* makeDataSources({
                  path: join(root, "user-data.sqlite"),
                  discovery: async () => [],
                  secrets: fileSecrets(join(root, "secrets")),
                  access,
                  checkout: () => Effect.succeed(checkout),
                  daemon: {
                    sources: daemonSources({
                      mode: state.current,
                      changes: state.changes,
                      home: () => home,
                    }),
                    workspace: () => Effect.succeed(WS),
                  },
                });
              })
            ).pipe(Layer.provide(DataSourceAccess.live));

            const services = DataQueries.layer.pipe(
              Layer.provideMerge(Layer.merge(dataSources, QueryLog.layer)),
              Layer.provideMerge(approvalLayer())
            );

            yield* Effect.gen(function* () {
              const store = yield* EventStore;
              const sources = yield* DataSources;
              const queries = yield* DataQueries;

              yield* store.commit({
                commandId: null,
                decide: () =>
                  Effect.succeed([
                    workspaceEvent(checkout),
                    ...allSessionEvents(checkout),
                    ...runningReviewEvents(),
                  ]),
              });

              const data = sessionDataTools(store, sources, queries);

              for (const [, caller] of CONFINED_CALLERS) {
                yield* send(caller, "Inspect daemon state");
                const tools = dataTools(caller, { ...unavailableSessions, data });

                const queried = yield* Effect.promise(() =>
                  callTool(tools, "query", {
                    source: "Daemon · state",
                    sql: "SELECT body FROM findings",
                  })
                );

                const described = yield* Effect.promise(() =>
                  callTool(tools, "describe", {
                    source: "Daemon · state",
                    table: "findings",
                  })
                );

                for (const result of [queried, described]) {
                  expect(result.isError).toBe(true);
                  expect(replyText(result)).toContain("E-DATA-DENIED");
                  expect(replyText(result)).toContain("SR's paired Sweeps");
                  expect(replyText(result)).not.toContain(SIBLING_DB_SECRET);
                }
              }

              for (const [, caller] of OPEN_CALLERS) {
                yield* send(caller, "Inspect daemon state");
                const tools = dataTools(caller, { ...unavailableSessions, data });

                const queried = yield* Effect.promise(() =>
                  callTool(tools, "query", {
                    source: "Daemon · state",
                    sql: "SELECT body FROM findings",
                  })
                );

                const described = yield* Effect.promise(() =>
                  callTool(tools, "describe", { source: "Daemon · state", table: "findings" })
                );

                expect(queried.isError).not.toBe(true);
                expect(replyText(queried)).toContain(SIBLING_DB_SECRET);
                expect(described.isError).not.toBe(true);
                expect(replyText(described)).toContain("body");
              }
            }).pipe(Effect.provide(services));
          }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
        )
      );
    } finally {
      removeTempDir(root);
    }
  }, 60_000);
});

describe("Surface family 3: Self-Traces and daemon_logs / desktop_view", () => {
  test("confined Subagents and unfollowable chains are refused Self-Traces, daemon_logs, and desktop_view; Lead and Lead Subagent still read", async () => {
    const layer = TraceSessions.layer.pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")));
    const traceStore = traceStoreWithSelfSpan(SIBLING_SPAN_NAME);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const traceSessions = yield* TraceSessions;

        const checkout = yield* Effect.acquireRelease(
          Effect.sync(() => newTempDir("v368-obs-")),
          (dir) => Effect.sync(() => removeTempDir(dir))
        );

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              workspaceEvent(checkout),
              ...allSessionEvents(checkout),
              ...runningReviewEvents(),
            ]),
        });

        const mode = Effect.succeed(developerMode({ stored: true, polarisWorkspaceId: WS }));
        const held = heldFromPairs(store);

        const traceService = sessionTraceTools(
          traceStore,
          { setup: () => Effect.die("unused") },
          traceSessions,
          undefined,
          mode,
          undefined,
          (id) => held(id, "Polaris's own traces")
        );

        const { commands } = fakeCommands();
        attachInspectionTools(commands, {
          enabled: Effect.succeed(true),
          logs: () => Effect.succeed(SIBLING_LOG_SECRET),
          snapshot: () =>
            Effect.succeed({
              capturedAt: 1,
              windows: [
                {
                  id: 1,
                  title: "Polaris",
                  focused: true,
                  bounds: { x: 0, y: 0, width: 300, height: 200 },
                  view: DESKTOP_MARKER,
                },
              ],
            }),
          held,
        });

        for (const [, caller] of CONFINED_CALLERS) {
          const tTools = traceTools(caller, { ...unavailableSessions, traces: traceService });
          const iTools = yield* Effect.promise(() => inspectionTools(commands, caller));

          const traces = yield* Effect.promise(() => callTool(tTools, "traces", { scope: "self" }));

          const logs = yield* Effect.promise(() => callTool(iTools, "daemon_logs", {}));
          const desktop = yield* Effect.promise(() => callTool(iTools, "desktop_view", {}));

          expect(traces.isError).toBe(true);
          expect(replyText(traces)).toContain("E-TRACE-UNAVAILABLE");
          expect(replyText(traces)).toContain("SR's paired Sweeps");
          expect(replyText(traces)).not.toContain(SIBLING_SPAN_NAME);

          expect(logs.isError).toBe(true);
          expect(replyText(logs)).toContain("E-SWEEP-INDEPENDENT");
          expect(replyText(logs)).toContain("SR's paired Sweeps");
          expect(replyText(logs)).not.toContain(SIBLING_LOG_SECRET);

          expect(desktop.isError).toBe(true);
          expect(replyText(desktop)).toContain("E-SWEEP-INDEPENDENT");
          expect(replyText(desktop)).not.toContain(DESKTOP_MARKER);
        }

        for (const [, caller] of OPEN_CALLERS) {
          const tTools = traceTools(caller, { ...unavailableSessions, traces: traceService });
          const iTools = yield* Effect.promise(() => inspectionTools(commands, caller));

          const traces = yield* Effect.promise(() => callTool(tTools, "traces", { scope: "self" }));

          const logs = yield* Effect.promise(() => callTool(iTools, "daemon_logs", {}));

          const desktop = yield* Effect.promise(() => callTool(iTools, "desktop_view", {}));

          expect(desktop.isError).not.toBe(true);
          expect(replyText(desktop)).toContain(DESKTOP_MARKER);
          expect(traces.isError).not.toBe(true);
          expect(replyText(traces)).toContain(SIBLING_SPAN_NAME);
          expect(logs.isError).not.toBe(true);
          expect(replyText(logs)).toContain(SIBLING_LOG_SECRET);
        }
      }).pipe(Effect.scoped, Effect.provide(layer))
    );
  });
});

describe("Surface family 4: Constellation status and Logbook", () => {
  const constellationLayer = Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(":memory:")),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: (_binding, command: ConstellationCommand) =>
          Effect.succeed({
            attempts: Predicate.isTagged(command, "Dispatch") ? [] : [],
            newLeadSessionId: null,
            claimProbe: { dirtyPaths: [], branch: "polaris/SR", head: "head" },
            recordedChecks: [],
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    )
  );

  const runConstellationCase = async (caller: SessionId, asLead = false) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const graphs = yield* Constellations;

        yield* store.commit({
          commandId: CommandId.make("seed"),
          decide: () =>
            Effect.succeed([
              workspaceEvent(),
              ...allSessionEvents(),
              ...runningReviewEvents(asLead ? undefined : caller),
            ]),
        });

        const binding = asLead
          ? McpBinding.cases.Lead.make({ constellationId: CID, sessionId: caller })
          : McpBinding.cases.Worker.make({
              constellationId: CID,
              attemptId: AttemptId.make("d1"),
              sessionId: caller,
            });

        const tools = constellationTools(binding, graphs);

        return {
          statusText: yield* Effect.promise(() => callTool(tools, "status", {})),
          statusJson: yield* Effect.promise(() =>
            callTool(tools, "status", { json: true, graph: true })
          ),
          logbook: yield* Effect.promise(() => callTool(tools, "logbook_read", { task: SR2 })),
        };
      }).pipe(Effect.provide(constellationLayer))
    );

  test.each(CONFINED_CALLERS)(
    "%s sees no sibling Claim in status and is refused sibling Logbook",
    async (_label, caller) => {
      const { statusText, statusJson, logbook } = await runConstellationCase(caller);

      expect(statusText.isError).not.toBe(true);
      expect(replyText(statusText)).not.toContain(SIBLING_CLAIM_SECRET);
      expect(statusJson.isError).not.toBe(true);
      expect(replyText(statusJson)).not.toContain(SIBLING_CLAIM_SECRET);

      expect(logbook.isError).toBe(true);
      expect(replyText(logbook)).toContain("E-AUTHORITY");
      expect(replyText(logbook)).not.toContain(SIBLING_LOGBOOK_SECRET);
    }
  );

  test("Lead and an unrelated worker on D still see sibling Claim in status and read sibling Logbook", async () => {
    const { statusText, statusJson, logbook } = await runConstellationCase(LEAD, true);

    expect(replyText(statusText)).toContain(SIBLING_CLAIM_SECRET);
    expect(replyText(statusJson)).toContain(SIBLING_CLAIM_SECRET);
    expect(logbook.isError).not.toBe(true);
    expect(replyText(logbook)).toContain(SIBLING_LOGBOOK_SECRET);

    const stranger = await runConstellationCase(STRANGER);

    expect(replyText(stranger.statusText)).toContain(SIBLING_CLAIM_SECRET);
    expect(stranger.logbook.isError).not.toBe(true);
    expect(replyText(stranger.logbook)).toContain(SIBLING_LOGBOOK_SECRET);
  });
});
