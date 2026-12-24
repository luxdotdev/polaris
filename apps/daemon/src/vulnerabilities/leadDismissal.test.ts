/**
 * A Lead's dismissal through the real `vulnerability_dismiss` tool, service and store (ADR 0146):
 * the commit alone binds the caller to a Lead seat, whatever the call says.
 */
import { describe, expect, test } from "bun:test";
import { leadDismissalLines } from "../constellation/loop/format.ts";
import { leadDismissalsIn } from "../constellation/loop/leadDismissals.ts";
import { stated } from "../mcp/tools/outcomes.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Actor,
  Attempt,
  CommandId,
  Constellation,
  ConstellationId,
  ConstellationResult,
  DomainEvent,
  LeadActor,
  SessionId,
  SetConstellationStateAction,
  SweepId,
  TaskId,
  VULNERABILITY_VIEW_META,
  VulnerabilityId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { graphData } from "../constellation/data.ts";
import {
  A,
  CID,
  dispatched,
  draft as attemptDraft,
  LEAD,
  WS,
} from "../engine/constellation.testing.ts";
import { sessionVulnerabilityTools, unavailableSessions } from "../mcp/sessions/index.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { EventStore } from "../store/EventStore.ts";
import { resolveVulnerability } from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { Vulnerabilities } from "./service.ts";
import { AT, as, finish, fixtureSession, layerAt, record, start } from "./service.testing.ts";
import { draft } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";

/** `dispatched()`'s worker: its Attempt covers the Sweeps it runs. */
const WORKER = SessionId.make("worker");

const OUTSIDER = SessionId.make("outsider");

const NAVIGATOR = SessionId.make("navigator");

const NEXT_LEAD = SessionId.make("next-lead");

const OTHER_LEAD = SessionId.make("other-lead");

const OTHER = ConstellationId.make("c-other");

const V1 = VulnerabilityId.make("V-1");

const V2 = VulnerabilityId.make("V-2");

const ours = new Constellation({ ...graphData(dispatched().graph), navigatorSessionId: NAVIGATOR });

const theirs = new Constellation({
  ...graphData(dispatched().graph),
  id: OTHER,
  leadSessionId: OTHER_LEAD,
  attempts: [],
});

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const seeded = Effect.gen(function* () {
  yield* commit([
    DomainEvent.cases.WorkspaceRegistered.make({
      workspace: new Workspace({
        id: WS,
        path: "/code/ws",
        name: "ws",
        isGitRepo: false,
        worktreeRoot: "/code/ws.worktrees",
        hidden: false,
        registeredAt: AT,
      }),
    }),
    ...[LEAD, WORKER, OUTSIDER, NAVIGATOR, NEXT_LEAD, OTHER_LEAD].map((id) =>
      DomainEvent.cases.SessionCreated.make({
        session: fixtureSession(id, WS, "claude", "claude-opus-5-5"),
      })
    ),
    ...[ours, theirs].map((graph) =>
      DomainEvent.cases.ConstellationStarted.make({
        constellationId: graph.id,
        revision: graph.revision,
        constellation: graph,
      })
    ),
  ]);
  // V-1: our worker's Sweep found it. V-2: a session outside every Constellation did.
  yield* start(WORKER);
  yield* record(WORKER, "SQL injection in the search route");
  yield* finish(WORKER);
  yield* start(OUTSIDER);
  yield* record(OUTSIDER, "Path traversal in the export route", "src/api/export.ts");
  yield* finish(OUTSIDER);
});

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

/** A world where `as(session)` calls the real tool as that session; `stored(id)` reads the log's fold. */
const world = <A>(
  use: (w: {
    readonly as: (
      sessionId: SessionId,
      id?: VulnerabilityId,
      requestId?: string
    ) => Promise<{ readonly error: boolean; readonly text: string; readonly view: unknown }>;
    readonly stored: (
      id: VulnerabilityId
    ) => Effect.Effect<ReturnType<typeof resolveVulnerability>, never, EventStore>;
  }) => Effect.Effect<A, unknown, EventStore | Vulnerabilities>,
  at = ":memory:",
  seed = true
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      if (seed) yield* seeded;
      const service = yield* Vulnerabilities;

      const sessions = {
        ...unavailableSessions,
        // Isolated from Engine here; Harness Subagent verification is tested in engine/leadDismissCall.test.ts.
        vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
      };

      return yield* use({
        as: async (sessionId, id = V1, requestId) => {
          const tool = leadDismissTool({ sessionId, ids: idempotency() }, sessions);

          const input = { id, reason: "false-positive", note: "The driver binds the term." };

          const result = await tool.call(
            requestId === undefined ? input : Object.assign({ requestId }, input)
          );

          return {
            error: result.isError === true,
            text: textOf(result.content)
              .map((part) => part.text)
              .join("\n"),
            view: result._meta?.[VULNERABILITY_VIEW_META],
          };
        },
        stored: (id) =>
          EventStore.use((store) =>
            Effect.map(store.model, (model) =>
              resolveVulnerability(model.vulnerabilities!.get(WS)!, id)
            )
          ),
      });
    }).pipe(Effect.provide(layerAt(at)))
  );

const userReopens = (id: VulnerabilityId) =>
  Vulnerabilities.use((service) =>
    service.command({
      workspaceId: WS,
      caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
      commandId: CommandId.make(`reopen-${id}`),
      command: VulnerabilityCommand.Reopen({ vulnerabilityId: id }),
    })
  );

describe("the bound Lead dismisses its own Constellation's record", () => {
  test("recorded and said back as the Lead's, stamped with its session, Harness and Model", () =>
    world(({ as, stored }) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() => as(LEAD));

        expect(result.error).toBe(false);
        expect(result.text).toStartWith(`V-1: Dismissed by the Lead of ${CID} (claude · `);
        expect(result.text).toContain(
          '), not the user as False positive: "The driver binds the term."'
        );
        expect(result.text).toContain("only the user can dismiss it again");
        expect(Predicate.isTagged(result.view, "LeadDismissed")).toBe(true);
        expect(result.view).toMatchObject({ note: "The driver binds the term." });

        const v1 = yield* stored(V1);

        expect(v1?.status).toBe("dismissed");
        expect(v1?.dismissal?.lead?.lead).toMatchObject({
          constellationId: CID,
          sessionId: LEAD,
          harness: "claude",
          model: "claude-opus-5-5",
        });
      })
    ));
});

describe("every other caller is refused, and nothing changes", () => {
  test.each([
    ["its worker, though the record is its own find", WORKER, V1, "E-LEAD-ONLY"],
    ["its Navigator", NAVIGATOR, V1, "E-LEAD-ONLY"],
    ["a session outside every Constellation", OUTSIDER, V1, "E-LEAD-ONLY"],
    ["another Constellation's Lead", OTHER_LEAD, V1, "E-LEAD-SCOPE"],
    ["the Lead, on a record no Sweep of its Constellation found", LEAD, V2, "E-LEAD-SCOPE"],
  ] as const)("%s", (_name, session, id, code) =>
    world(({ as, stored }) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() => as(session, id));

        expect(result.error).toBe(true);
        expect(result.text).toContain(code);
        // The Clients render a refusal from its view (ADR 0123).
        expect(Predicate.isTagged(result.view, "Refused")).toBe(true);
        expect((yield* stored(id))?.status).toBe("open");
      })
    )
  );

  test("a former Lead, once it has handed over; its successor may", () =>
    world(({ as, stored }) =>
      Effect.gen(function* () {
        yield* commit([
          DomainEvent.cases.LeadChanged.make({
            constellationId: CID,
            revision: ours.revision + 1,
            from: LEAD,
            to: NEXT_LEAD,
            summary: "Handing over.",
            requestId: null,
          }),
        ]);

        expect((yield* Effect.promise(() => as(LEAD))).text).toContain("E-LEAD-ONLY");
        expect((yield* stored(V1))?.status).toBe("open");
        expect((yield* Effect.promise(() => as(NEXT_LEAD))).error).toBe(false);
      })
    ));

  test("V-357: after hand-over, a Sweep the former Lead ran gives the successor Lead no authority", () =>
    world(({ as, stored }) =>
      Effect.gen(function* () {
        // LEAD runs a Sweep covered by an Attempt on the Constellation, then hands over to NEXT_LEAD.
        yield* commit([
          DomainEvent.cases.AttemptStarted.make({
            constellationId: CID,
            revision: ours.revision + 1,
            attempt: attemptDraft(A, "a-lead-gate", LEAD),
          }),
        ]);
        yield* start(LEAD);
        yield* record(LEAD, "Former lead's own finding", "src/api/lead.ts");
        yield* finish(LEAD);
        yield* commit([
          DomainEvent.cases.LeadChanged.make({
            constellationId: CID,
            revision: ours.revision + 2,
            from: LEAD,
            to: NEXT_LEAD,
            summary: "Handing over.",
            requestId: null,
          }),
        ]);

        const v3 = VulnerabilityId.make("V-3");
        const refused = yield* Effect.promise(() => as(NEXT_LEAD, v3));

        expect(refused.error).toBe(true);
        expect(refused.text).toContain("E-LEAD-SCOPE");
        expect((yield* stored(v3))?.status).toBe("open");
      })
    ));

  test("V-399: the Lead of a paused Constellation, until it is resumed", () =>
    world(({ as, stored }) =>
      Effect.gen(function* () {
        yield* commit([
          DomainEvent.cases.ConstellationStateChanged.make({
            constellationId: CID,
            revision: ours.revision + 1,
            state: "paused",
          }),
        ]);

        const paused = yield* Effect.promise(() => as(LEAD));

        expect(paused.error).toBe(true);
        expect(paused.text).toContain("E-LEAD-ONLY");
        expect(paused.text).toContain("paused");
        expect((yield* stored(V1))?.status).toBe("open");

        yield* commit([
          DomainEvent.cases.ConstellationStateChanged.make({
            constellationId: CID,
            revision: ours.revision + 2,
            state: "running",
          }),
        ]);

        expect((yield* Effect.promise(() => as(LEAD))).error).toBe(false);
        expect((yield* stored(V1))?.status).toBe("dismissed");
      })
    ));

  test.each(["completed", "archived"] as const)("the Lead of a %s Constellation", (state) =>
    world(({ as }) =>
      Effect.gen(function* () {
        yield* commit([
          DomainEvent.cases.ConstellationStateChanged.make({
            constellationId: CID,
            revision: ours.revision + 1,
            state,
          }),
        ]);

        expect((yield* Effect.promise(() => as(LEAD))).text).toContain("E-LEAD-ONLY");
      })
    )
  );
});

test("an id the Lead can't see points it at every checkout, not its own", () =>
  world(({ as }) =>
    Effect.gen(function* () {
      const result = yield* Effect.promise(() => as(LEAD, VulnerabilityId.make("V-999")));

      expect(result.text).toContain("E-UNKNOWN");
      expect(result.text).toContain('vulnerabilities { checkout: "all" }');
      expect(result.text).not.toContain("in this checkout");
    })
  ));

describe("the user's reopen ends the Lead's authority", () => {
  test("a replay of the same call acts once and says the user reopened it; a new call is refused", () =>
    world(({ as, stored }) =>
      Effect.gen(function* () {
        expect((yield* Effect.promise(() => as(LEAD, V1, "dismiss-1"))).error).toBe(false);
        yield* userReopens(V1);

        const replayed = yield* Effect.promise(() => as(LEAD, V1, "dismiss-1"));

        // The retry is told what happened to its dismissal, not a store fault.
        expect(replayed.error).toBe(false);
        expect(replayed.text).toContain(
          "V-1: your dismissal (False positive) was recorded, and the user has reopened it since."
        );
        expect(replayed.text).toContain("Only the user can dismiss it again");
        expect((yield* stored(V1))?.status).toBe("open");

        const again = yield* Effect.promise(() => as(LEAD, V1, "dismiss-2"));

        expect(again.text).toContain("E-USER-REOPENED");
        expect((yield* stored(V1))?.reopenedByUser).toBe(true);
      })
    ));
});

test("the user's reopen still binds the Lead after the Daemon restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lead-dismissal-"));
  const at = join(dir, "state.sqlite");

  try {
    await world(
      ({ as }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => as(LEAD, V1));
          yield* userReopens(V1);
        }),
      at
    );

    await world(
      ({ as, stored }) =>
        Effect.gen(function* () {
          const v = yield* stored(V1);

          expect(v?.reopenedByUser).toBe(true);
          expect(v?.lastLeadDismissal).toMatchObject({
            note: "The driver binds the term.",
            dismissal: { lead: { sessionId: LEAD } },
          });
          expect(v?.lastLeadDismissal?.reopenedAt).not.toBeNull();
          expect((yield* Effect.promise(() => as(LEAD, V1))).text).toContain("E-USER-REOPENED");
        }),
      at,
      false
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Constellation's completion lists a Lead dismissal made outside any Loop, reopened or not", () =>
  world(({ as }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() => as(LEAD, V1));
      yield* userReopens(V1);

      const entries = yield* EventStore.use((store) =>
        Effect.map(store.model, leadDismissalsIn(CID))
      );

      const completed = stated(
        new ConstellationResult({ summary: "", next: "", revision: 1, sequence: null }),
        SetConstellationStateAction.cases.Complete.make({}),
        leadDismissalLines(entries)
      );

      expect(completed.summary).toContain(
        "Dismissed by the lead, not the user (1):\n  V-1 (High, False positive, reopened by the user, now Open): "
      );
      expect(completed.summary).toContain("The driver binds the term.");
      expect(
        yield* EventStore.use((store) => Effect.map(store.model, leadDismissalsIn(OTHER)))
      ).toEqual([]);
    })
  ));

test("a request that already calls itself a Lead is refused before anything is decided", () =>
  world(({ stored }) =>
    Effect.gen(function* () {
      const forged = VulnerabilityCaller.Lead({
        seats: [
          {
            lead: new LeadActor({
              constellationId: CID,
              sessionId: WORKER,
              harness: "claude",
              model: null,
            }),
            sweeps: new Set([SweepId.make("S-1"), SweepId.make("S-2")]),
          },
        ],
      });

      const refused = yield* Vulnerabilities.use((service) =>
        service.command({
          workspaceId: WS,
          caller: forged,
          commandId: CommandId.make("forged"),
          command: VulnerabilityCommand.Merge({ from: V1, into: V2 }),
        })
      ).pipe(Effect.flip);

      expect(refused).toMatchObject({ code: "E-LEAD-ONLY" });
      expect((yield* stored(V1))?.mergedInto).toBeNull();
    })
  ));

test("V-358: vulnerability_dismiss forwards call metadata to the verifier and fails closed without Engine", () =>
  world(({ stored }) =>
    Effect.gen(function* () {
      const service = yield* Vulnerabilities;

      // Default verifier (no Engine wired) fails closed.
      const unwired = leadDismissTool(
        { sessionId: LEAD, ids: idempotency() },
        { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
      );

      const denied = yield* Effect.promise(() =>
        unwired.call({ id: V1, reason: "false-positive", note: "Checked." })
      );

      expect(denied.isError).toBe(true);
      expect(
        textOf(denied.content)
          .map((p) => p.text)
          .join("\n")
      ).toContain("E-LEAD-ONLY");
      expect((yield* stored(V1))?.status).toBe("open");

      // Wired verifier receives claudecode/toolUseId, ai.opencode/sessionID and raw arguments.
      const seen: Array<{ readonly id: string | null; readonly caller: string | null }> = [];

      const wired = leadDismissTool(
        { sessionId: LEAD, ids: idempotency() },
        {
          ...unavailableSessions,
          vulnerabilities: sessionVulnerabilityTools(service, (_sessionId, call) => {
            seen.push({ id: call.id, caller: call.caller });

            return Effect.void;
          }),
        }
      );

      const ok = yield* Effect.promise(() =>
        wired.call({ id: V1, reason: "false-positive", note: "Checked." }, undefined, {
          "claudecode/toolUseId": "toolu_abc",
          "ai.opencode/sessionID": "oc-1",
        })
      );

      expect(ok.isError).not.toBe(true);
      expect(seen).toEqual([{ id: "toolu_abc", caller: "oc-1" }]);
    })
  ));

test("V-373: agent merge of Lead-dismissed record into another Lead-dismissed or user-dismissed record is refused and never reads Dismissed by the user", () =>
  world(({ as: dismiss, stored }) =>
    Effect.gen(function* () {
      // Seed V-3 owned by OTHER_LEAD's Constellation (`theirs`) so we can test both 1A and 1B.
      const otherWorker = SessionId.make("other-worker");

      yield* commit([
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(otherWorker, WS, "claude", "claude-opus-5-5"),
        }),
        DomainEvent.cases.AttemptStarted.make({
          constellationId: OTHER,
          revision: theirs.revision + 1,
          attempt: attemptDraft(A, "a-other-worker", otherWorker),
        }),
      ]);
      yield* start(otherWorker);
      yield* record(otherWorker, "Other constellation flaw", "src/other.ts");
      yield* finish(otherWorker);

      const v3 = VulnerabilityId.make("V-3");

      // LEAD dismisses V-1 (ours), OTHER_LEAD dismisses V-3 (theirs), user dismisses V-2.
      expect((yield* Effect.promise(() => dismiss(LEAD, V1))).error).toBe(false);
      expect((yield* Effect.promise(() => dismiss(OTHER_LEAD, v3))).error).toBe(false);
      yield* Vulnerabilities.use((service) =>
        service.command({
          workspaceId: WS,
          caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
          commandId: CommandId.make("user-dismiss-v2"),
          command: VulnerabilityCommand.Dismiss({
            vulnerabilityId: V2,
            reason: "used-in-tests",
            note: "Test helper only",
          }),
        })
      );

      const service = yield* Vulnerabilities;

      const sessions = {
        ...unavailableSessions,
        vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
      };

      const leadTools = vulnerabilityTools({ sessionId: LEAD, ids: idempotency() }, sessions);

      const callTool = (name: string, input: Record<string, string>) =>
        Effect.promise(async () => {
          const result = await leadTools.find((t) => t.name === name)!.call(input);

          return {
            error: result.isError === true,
            text: textOf(result.content)
              .map((p) => p.text)
              .join("\n"),
          };
        });

      // 1A: Lead tries merging its Lead-dismissed V-1 into OTHER's Lead-dismissed V-3.
      const mergeLeadLead = yield* callTool("vulnerability_record", { id: V1, duplicateOf: v3 });

      expect(mergeLeadLead.error).toBe(true);
      expect(mergeLeadLead.text).toStartWith("E-USER-ONLY");

      // 1B: Lead tries merging its Lead-dismissed V-1 into user-dismissed V-2.
      const mergeLeadUser = yield* callTool("vulnerability_record", { id: V1, duplicateOf: V2 });

      expect(mergeLeadUser.error).toBe(true);
      expect(mergeLeadUser.text).toStartWith("E-USER-ONLY");

      // V-1 stays unmerged, stays in C1's Lead dismissals, and never reads "Dismissed by the user".
      expect((yield* stored(V1))?.mergedInto).toBeNull();
      expect(
        (yield* EventStore.use((s) => Effect.map(s.model, leadDismissalsIn(CID)))).map((e) => e.id)
      ).toEqual([V1]);

      const readV1 = yield* callTool("vulnerabilities", { id: V1 });

      expect(readV1.error).toBe(false);
      expect(readV1.text).toContain(`Dismissed by the Lead of ${CID}`);
      expect(readV1.text).not.toContain("Dismissed by the user");
    })
  ));

test("V-376: after handover, former Lead's Gate Sweep (even Loop-stamped) gives successor Lead no authority over older or new records", () =>
  world(({ as: dismiss, stored }) =>
    Effect.gen(function* () {
      const gateAttempt = Schema.decodeSync(Attempt)({
        ...Schema.encodeSync(Attempt)(attemptDraft(A, "a-lead-gate-loop", LEAD)),
        dispatchedInLoop: { taskId: TaskId.make("L1"), round: 1 },
      });

      yield* commit([
        DomainEvent.cases.AttemptStarted.make({
          constellationId: CID,
          revision: ours.revision + 1,
          attempt: gateAttempt,
        }),
      ]);
      yield* start(LEAD);
      // Re-find pre-Constellation V-2 via `known`, and record a new V-3 in the Gate Sweep.
      const reFind = draft("Path traversal in the export route", "medium", "src/api/export.ts");

      yield* as(
        LEAD,
        VulnerabilityCommand.Record({
          draft: reFind,
          fingerprints: fingerprintsOf(reFind, null),
          known: V2,
        })
      );
      yield* record(LEAD, "Former lead gate finding", "src/api/gate.ts");
      yield* finish(LEAD);

      // Settle Gate Attempt and hand over from LEAD to NEXT_LEAD.
      yield* commit([
        DomainEvent.cases.AttemptSettled.make({
          constellationId: CID,
          revision: ours.revision + 2,
          attemptId: gateAttempt.id,
          attemptRevision: 1,
          outcome: "lost",
          reason: "Handover",
        }),
        DomainEvent.cases.LeadChanged.make({
          constellationId: CID,
          revision: ours.revision + 3,
          from: LEAD,
          to: NEXT_LEAD,
          summary: "Dismiss V-2 as false-positive.",
          requestId: null,
        }),
      ]);

      const v3 = VulnerabilityId.make("V-3");
      const onOlder = yield* Effect.promise(() => dismiss(NEXT_LEAD, V2));
      const onNew = yield* Effect.promise(() => dismiss(NEXT_LEAD, v3));

      expect(onOlder.error).toBe(true);
      expect(onOlder.text).toContain("E-LEAD-SCOPE");
      expect((yield* stored(V2))?.status).toBe("open");

      expect(onNew.error).toBe(true);
      expect(onNew.text).toContain("E-LEAD-SCOPE");
      expect((yield* stored(v3))?.status).toBe("open");
    })
  ));

describe("V-379: multi-Constellation Lead never dismisses a record shared across two open Constellations", () => {
  test("disjoint workers (C1 first found V-1, C2 re-found V-1): Lead of both open C1 and C2 is refused so C2's reports never omit the dismissal", () =>
    world(({ as: dismiss, stored }) =>
      Effect.gen(function* () {
        const w2 = SessionId.make("c2-worker");

        const c2 = new Constellation({
          ...graphData(dispatched().graph),
          id: ConstellationId.make("c-two"),
          leadSessionId: LEAD,
          attempts: [attemptDraft(A, "a-c2-worker", w2)],
        });

        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(w2, WS, "claude", "claude-opus-5-5"),
          }),
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: c2.id,
            revision: c2.revision,
            constellation: c2,
          }),
        ]);

        // C2's worker re-finds V-1 (first recorded by C1's WORKER).
        yield* start(w2);
        yield* record(w2, "SQL injection in the search route");
        yield* finish(w2);

        const refused = yield* Effect.promise(() => dismiss(LEAD, V1));

        expect(refused.error).toBe(true);
        expect(refused.text).toContain("E-LEAD-SCOPE");
        expect(refused.text).toContain("more than one open Constellation");
        expect((yield* stored(V1))?.status).toBe("open");
        expect(yield* EventStore.use((s) => Effect.map(s.model, leadDismissalsIn(CID)))).toEqual(
          []
        );
        expect(yield* EventStore.use((s) => Effect.map(s.model, leadDismissalsIn(c2.id)))).toEqual(
          []
        );
      })
    ));

  test("overlapping Attempts on one worker (both C1 and C2 match firstFoundBy): Lead of both open C1 and C2 is refused", () =>
    world(({ as: dismiss, stored }) =>
      Effect.gen(function* () {
        const sharedWorker = SessionId.make("shared-worker");

        const c2 = new Constellation({
          ...graphData(dispatched().graph),
          id: ConstellationId.make("c-overlap"),
          leadSessionId: LEAD,
          attempts: [attemptDraft(A, "a-overlap-c2", sharedWorker)],
        });

        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(sharedWorker, WS, "claude", "claude-opus-5-5"),
          }),
          DomainEvent.cases.AttemptStarted.make({
            constellationId: CID,
            revision: ours.revision + 1,
            attempt: attemptDraft(A, "a-overlap-c1", sharedWorker),
          }),
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: c2.id,
            revision: c2.revision,
            constellation: c2,
          }),
        ]);

        yield* start(sharedWorker);
        yield* record(sharedWorker, "Ambiguous ownership flaw", "src/ambiguous.ts");
        yield* finish(sharedWorker);

        const v3 = VulnerabilityId.make("V-3");
        const refused = yield* Effect.promise(() => dismiss(LEAD, v3));

        expect(refused.error).toBe(true);
        expect(refused.text).toContain("E-LEAD-SCOPE");
        expect((yield* stored(v3))?.status).toBe("open");
      })
    ));

  test("disjoint records across two open Constellations led by one session still dismiss under the owning Constellation", () =>
    world(({ as: dismiss, stored }) =>
      Effect.gen(function* () {
        const w2 = SessionId.make("c2-only-worker");

        const c2 = new Constellation({
          ...graphData(dispatched().graph),
          id: ConstellationId.make("c-disjoint"),
          leadSessionId: LEAD,
          attempts: [attemptDraft(A, "a-c2-only", w2)],
        });

        yield* commit([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(w2, WS, "claude", "claude-opus-5-5"),
          }),
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: c2.id,
            revision: c2.revision,
            constellation: c2,
          }),
        ]);
        yield* start(w2);
        yield* record(w2, "C2 only flaw", "src/c2-only.ts");
        yield* finish(w2);

        // V-1 belongs solely to CID (c2 has no credit on V-1).
        const ok = yield* Effect.promise(() => dismiss(LEAD, V1));

        expect(ok.error).toBe(false);
        expect((yield* stored(V1))?.dismissal?.lead?.lead.constellationId).toBe(CID);
      })
    ));
});
