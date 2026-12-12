/**
 * V-406 (ADR 0146): no Lead dismissal lowers a Loop's count unless that Loop's reports list it.
 * A record another open Constellation's Loop counts stays the user's to dismiss.
 */
import { describe, expect, test } from "bun:test";
import {
  Constellation,
  ConstellationId,
  CountSource,
  DomainEvent,
  ExitCondition,
  leadDismissalsOf,
  Loop,
  SessionId,
  VulnerabilityCheckout,
  Workspace,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { leadDismissalsIn } from "../constellation/loop/leadDismissals.ts";
import { graphData } from "../constellation/data.ts";
import { A, CID, dispatched, LEAD, WS } from "../engine/constellation.testing.ts";
import { sessionVulnerabilityTools, unavailableSessions } from "../mcp/sessions/index.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { EventStore } from "../store/EventStore.ts";
import { Vulnerabilities } from "./service.ts";
import { AT, finish, fixtureSession, layerAt, record, start } from "./service.testing.ts";

/** `dispatched()`'s worker: its Attempt in CID covers its unstamped Workspace-directory Sweep. */
const WORKER = SessionId.make("worker");

const OTHER_LEAD = SessionId.make("other-lead");

const C2 = ConstellationId.make("c-two");

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const countLoop = new Loop({
  taskId: A,
  until: ExitCondition.cases.Count.make({
    of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
    atMost: 0,
  }),
  cap: 3,
  round: 1,
  status: "running",
  rounds: [],
  endedBy: null,
  endedReason: null,
  handedUpAt: null,
  handedUpReason: null,
});

/** C2: a Count Loop over its Lead's checkout, the Workspace directory, and no Sweep of its own. */
const c2 = (lead: SessionId, state: Constellation["state"]) =>
  new Constellation({
    ...graphData(dispatched().graph),
    id: C2,
    leadSessionId: lead,
    attempts: [],
    loops: [countLoop],
    state,
  });

const dismissAs = (sessionId: SessionId, id: string) =>
  Effect.gen(function* () {
    const service = yield* Vulnerabilities;

    const sessions = {
      ...unavailableSessions,
      vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
    };

    const caller = { sessionId, ids: idempotency() };
    const tools = [...vulnerabilityTools(caller, sessions), leadDismissTool(caller, sessions)];
    const tool = tools.find((t) => t.name === "vulnerability_dismiss")!;

    const result = yield* Effect.promise(() =>
      tool.call({ id, reason: "false-positive", note: "Waved through." })
    );

    return {
      isError: result.isError === true,
      text: textOf(result.content)
        .map((part) => part.text)
        .join("\n"),
    };
  });

/** C2's Loop as `vulnerabilities.books` summarizes it: open High-or-above and Lead-dismissed. */
const c2Loop = Effect.gen(function* () {
  const books = yield* (yield* Vulnerabilities).books(WS);
  const loop = books.loops.find((entry) => entry.constellationId === C2)!;

  return { high: loop.open.critical + loop.open.high, leadDismissed: loop.leadDismissed };
});

const open = Effect.gen(function* () {
  const all = (yield* (yield* Vulnerabilities).selected(
    WS,
    VulnerabilityCheckout.cases.All.make({})
  )).book;

  return [...all.vulnerabilities.values()].flatMap((v) =>
    v.status === "open" ? [String(v.id)] : []
  );
});

/** V-1: CID's worker found it in the Workspace directory, where C2's Count Loop also counts it. */
const world = <A, E>(
  c2Lead: SessionId,
  c2State: Constellation["state"],
  use: Effect.Effect<A, E, EventStore | Vulnerabilities>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* commit([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: `/code/${WS}`,
            name: "ws",
            isGitRepo: false,
            worktreeRoot: `/code/${WS}.worktrees`,
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[LEAD, WORKER, OTHER_LEAD].map((id) =>
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(id, WS, "claude", "claude-opus-5-5"),
          })
        ),
        ...[dispatched().graph, c2(c2Lead, c2State)].map((graph) =>
          DomainEvent.cases.ConstellationStarted.make({
            constellationId: graph.id,
            revision: graph.revision,
            constellation: graph,
          })
        ),
      ]);
      yield* start(WORKER);
      yield* record(WORKER, "Critical auth bypass in root");
      yield* finish(WORKER);

      return yield* use;
    }).pipe(Effect.orDie, Effect.provide(layerAt(":memory:")))
  );

describe("V-406: a Lead dismissal never lowers another Constellation's Loop count unlisted", () => {
  for (const [name, c2Lead] of [
    ["the same Lead leads both", LEAD],
    ["another session leads C2", OTHER_LEAD],
  ] as const)
    test(`${name}: CID's Lead may not dismiss a record C2's Count Loop counts`, () =>
      world(
        c2Lead,
        "running",
        Effect.gen(function* () {
          expect(yield* open).toEqual(["V-1"]);
          expect(yield* c2Loop).toEqual({ high: 1, leadDismissed: 0 });

          const refused = yield* dismissAs(LEAD, "V-1");

          expect(refused.isError).toBe(true);
          expect(refused.text).toStartWith(
            "E-LEAD-SCOPE: V-1 is also counted by a Loop of another open Constellation"
          );
          // C2's count still reads V-1, so its Loop cannot exit on a dismissal it does not list.
          expect(yield* open).toEqual(["V-1"]);
          expect(yield* c2Loop).toEqual({ high: 1, leadDismissed: 0 });

          const model = yield* EventStore.use((s) => s.model);

          expect(leadDismissalsIn(C2)(model)).toEqual([]);
          expect(leadDismissalsIn(CID)(model)).toEqual([]);
        })
      ));

  test("once C2 has completed, its Loop no longer counts, and CID's Lead dismisses and lists it", () =>
    world(
      OTHER_LEAD,
      "completed",
      Effect.gen(function* () {
        const dismissed = yield* dismissAs(LEAD, "V-1");

        expect(dismissed.isError).toBe(false);
        expect(yield* open).toEqual([]);

        const model = yield* EventStore.use((s) => s.model);
        const book = model.vulnerabilities!.get(WS)!;

        expect(leadDismissalsIn(CID)(model).map((e) => String(e.id))).toEqual(["V-1"]);
        expect(leadDismissalsOf([...book.vulnerabilities.values()], CID)).toHaveLength(1);
      })
    ));
});
