/**
 * V-405 (ADR 0146): a Lead that is also a confined running pair is confined in
 * `vulnerability_dismiss` exactly as in every other tool, through the real tools and store.
 */
import { describe, expect, test } from "bun:test";
import {
  Constellation,
  ConstellationId,
  DomainEvent,
  SessionId,
  VULNERABILITY_VIEW_META,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { graphData } from "../constellation/data.ts";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { CID, dispatched, LEAD } from "../engine/constellation.testing.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { EventStore } from "../store/EventStore.ts";
import { commit, pairSession, run, seeded } from "./runningRound.testing.ts";
import { finish, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

/** `dispatched()`'s worker: its Attempt in C2 covers the Sweeps it runs. */
const WORKER = SessionId.make("worker");

const C2 = ConstellationId.make("c-two");

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const toolsFor = (sessionId: SessionId) =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const sessions = {
      ...unavailableSessions,
      vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
    };

    const caller = { sessionId, ids: idempotency() };
    const tools = [...vulnerabilityTools(caller, sessions), leadDismissTool(caller, sessions)];

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(async () => {
        const result = await tools.find((tool) => tool.name === name)!.call(input);

        return {
          isError: result.isError === true,
          text: textOf(result.content)
            .map((part) => part.text)
            .join("\n"),
          meta: JSON.stringify(result._meta?.[VULNERABILITY_VIEW_META] ?? null),
        };
      });
  });

const sequence = EventStore.use((store) => Effect.map(store.model, (model) => model.sequence));

/**
 * Round 2 of CID's paired review running; ONE and TWO pairs in their own Worktrees. V-1 by ONE,
 * V-2 by TWO (Round 1, published), V-3 by C2's worker in /tmp/wt-other, V-4 TWO's unpublished.
 * `handover`: ONE, a confined running pair, becomes CID's Lead and C2 is led by `c2Lead`.
 */
const world = (c2Lead: SessionId, handover: boolean) =>
  Effect.gen(function* () {
    const { setup, rest } = seeded(2, false);

    yield* setup;
    yield* commit([
      ...pairSession(WORKER, "/tmp/wt-other"),
      DomainEvent.cases.ConstellationStarted.make({
        constellationId: C2,
        revision: 1,
        constellation: new Constellation({
          ...graphData(dispatched().graph),
          id: C2,
          leadSessionId: c2Lead,
        }),
      }),
    ]);
    yield* start(ONE);
    yield* record(ONE, "Own flaw", "src/own.ts");
    yield* finish(ONE);
    yield* start(TWO);
    yield* record(TWO, "Sibling flaw", "src/sib.ts");
    yield* finish(TWO);
    yield* start(WORKER);
    yield* record(WORKER, "Other checkout flaw", "src/other.ts");
    yield* finish(WORKER);
    yield* rest;

    if (handover) {
      const model = yield* EventStore.use((s) => s.model);
      const rev = model.constellations.get(CID)!.graph.revision;

      yield* commit([
        DomainEvent.cases.LeadChanged.make({
          constellationId: CID,
          revision: rev + 1,
          from: LEAD,
          to: ONE,
          summary: "Handover to pair one.",
          requestId: null,
        }),
      ]);
    }

    yield* start(TWO);
    yield* record(TWO, "Hidden sibling flaw", "src/hidden.ts");
  });

const DISMISS = { reason: "wont-fix", note: "Checked the record and the code." };

const FIXED_ANSWER =
  "E-SWEEP-INDEPENDENT: This session is a pair of running paired Sweeps and does not dismiss until its Round settles";

describe("V-405: a confined Lead is confined in vulnerability_dismiss", () => {
  test("V-405 (1): a confined Lead gets one fixed answer for a missing id, another checkout's record and a sibling's unpublished one, and commits nothing", () =>
    run(
      Effect.gen(function* () {
        yield* world(ONE, true);
        const one = yield* toolsFor(ONE);
        const before = yield* sequence;
        const missing = yield* one("vulnerability_dismiss", { id: "V-999", ...DISMISS });

        expect(missing.isError).toBe(true);
        expect(missing.text).toStartWith(FIXED_ANSWER);
        expect(missing.text).not.toContain("V-999");

        // V-3: C2's (which ONE leads) in /tmp/wt-other; V-4: sibling TWO's, unpublished; V-2: in view.
        for (const id of ["V-3", "V-4", "V-2", "V-1"])
          expect(yield* one("vulnerability_dismiss", { id, ...DISMISS })).toEqual(missing);
        expect(yield* sequence).toBe(before);
      })
    ));

  test("V-405 (2): a confined Lead cannot tell a record its sibling re-found in the running Round from an untouched one", () =>
    run(
      Effect.gen(function* () {
        yield* world(ONE, true);
        const two = yield* toolsFor(TWO);

        // TWO (running Round 2) re-finds V-2; V-1 stays untouched.
        expect(
          (yield* two("vulnerability_record", {
            id: "V-2",
            proof: [{ command: "two-proof", output: "secret" }],
          })).isError
        ).toBe(false);

        const one = yield* toolsFor(ONE);
        const before = yield* sequence;
        const touched = yield* one("vulnerability_dismiss", { id: "V-2", ...DISMISS });
        const untouched = yield* one("vulnerability_dismiss", { id: "V-1", ...DISMISS });

        expect(touched.text).toStartWith(FIXED_ANSWER);
        expect(untouched).toEqual(touched);
        expect(yield* sequence).toBe(before);
      })
    ));

  test("an unconfined Lead still dismisses its Constellation's record in another checkout", () =>
    run(
      Effect.gen(function* () {
        yield* world(LEAD, false);
        const lead = yield* toolsFor(LEAD);
        const dismissed = yield* lead("vulnerability_dismiss", { id: "V-3", ...DISMISS });

        expect(dismissed.isError).toBe(false);
        expect(dismissed.text).toContain("V-3: Dismissed by the Lead of c-two");
      })
    ));
});
