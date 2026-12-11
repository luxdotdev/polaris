/**
 * An unconfined agent's reads and writes against a running Round, through the real store and
 * service (ADR 0146): nothing the Round has not published decides what it sees or is refused.
 */
import { expect, test } from "bun:test";
import {
  CommandId,
  DomainEvent,
  type SessionId,
  SweepPairing,
  VulnerabilityBookKey,
  VulnerabilityCheckout,
  type VulnerabilityId,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { ONE, SR, SR1, TWO } from "../constellation/sweeps/testing.ts";
import { CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { commit, refusal, run, seeded } from "./runningRound.testing.ts";
import { finish, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const updateOn = (id: VulnerabilityId, patch: { fix?: string; suggestedFix?: string }) =>
  VulnerabilityCommand.Update({
    vulnerabilityId: id,
    evidence: null,
    suggestedFix: patch.suggestedFix ?? null,
    fix: patch.fix === undefined ? null : { commit: null, note: patch.fix },
    proposeDismissal: null,
    links: [],
  });

let commands = 0;

/** A write from `sessionId` as the agent tools send it: `home` names the record. */
const homeWrite = (sessionId: SessionId, command: VulnerabilityCommand, home: VulnerabilityId) =>
  Effect.gen(function* () {
    const service = yield* Vulnerabilities;
    const { caller } = yield* service.agent(sessionId);

    return yield* Effect.result(
      service.command({
        workspaceId: WS,
        caller,
        home,
        commandId: CommandId.make(`running-round-${++commands}`),
        command,
      })
    );
  });

/**
 * Round 1: ONE filed V-1 and V-2 in w1 (S-1), the Lead recorded a fix on V-1, and Round 2 runs:
 * ONE's S-2 confirmed V-1 no longer found, which Round 2 has not published.
 */
const roundTwoConfirmsFix = Effect.gen(function* () {
  const { setup, rest } = seeded(2, false);

  yield* setup;
  yield* start(ONE);
  yield* record(ONE, "First flaw", "src/one.ts");
  yield* record(ONE, "Second flaw", "src/two.ts");
  yield* finish(ONE);
  yield* rest;
  expect(refusal(yield* homeWrite(LEAD, updateOn(v(1), { fix: "Patched" }), v(1)))).toBeNull();
  yield* start(ONE);
  yield* finish(ONE, [v(1)]);

  const all = yield* (yield* Vulnerabilities).selected(
    WS,
    VulnerabilityCheckout.cases.All.make({})
  );

  // The stored rows hold the unpublished confirmation; only the agent's view must not.
  expect(all.book.vulnerabilities.get(v(1))?.status).toBe("fixed");
});

test("R1 finding 1: an unconfined agent reads a running Round's unpublished fix confirmation as not there", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwoConfirmsFix;

      const seen = yield* (yield* Vulnerabilities).seenIn(
        LEAD,
        WS,
        VulnerabilityCheckout.cases.All.make({})
      );

      const w1 = seen.books.books.find((book) => book.handle === "S-1");

      expect(seen.book.vulnerabilities.get(v(1))).toMatchObject({ status: "open", fixedBy: null });
      expect(w1?.open.high).toBe(2);
    })
  ));

test("R1 finding 3: an unconfined agent's cross-book fix is decided on what it sees, not on a running Round's confirmation", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwoConfirmsFix;

      const written = yield* homeWrite(LEAD, updateOn(v(1), { fix: "Patched again" }), v(1));

      const seen = yield* (yield* Vulnerabilities).seenIn(
        LEAD,
        WS,
        VulnerabilityCheckout.cases.All.make({})
      );

      expect(refusal(written)).toBeNull();
      // The stored row stays Fixed; the fix shows in the view the Lead was answered from.
      expect(seen.book.vulnerabilities.get(v(1))?.fixes.map((one) => one.note)).toEqual([
        "Patched",
        "Patched again",
      ]);
    })
  ));

test("R1 finding 2: a record only a running Round holds in the Lead's own checkout answers E-UNKNOWN with no holder", () =>
  run(
    Effect.gen(function* () {
      const { setup } = seeded(1, true);

      yield* setup;
      yield* start(ONE);
      yield* record(ONE, "Running Round's flaw", "src/running.ts");
      const planted = yield* homeWrite(LEAD, updateOn(v(1), { fix: "Patched" }), v(1));
      const missing = yield* homeWrite(LEAD, updateOn(v(77), { fix: "Patched" }), v(77));

      const fields = (result: typeof planted) =>
        JSON.stringify(refusal(result), ["_tag", "code", "message", "fix"]).replaceAll(
          "V-77",
          "V-1"
        );

      expect(refusal(planted)).toMatchObject({ code: "E-UNKNOWN" });
      expect(fields(planted)).toBe(fields(missing));
    })
  ));

test("R1 finding 5: a published Round's legacy update, with no Round stamp, stays visible while the next Round runs", () =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, false);

      yield* setup;
      yield* start(ONE);
      yield* record(ONE, "First flaw", "src/one.ts");
      // A Round-1 suggestion written before pairings carried a Round.
      yield* commit([
        DomainEvent.cases.VulnerabilityUpdated.make({
          workspaceId: WS,
          vulnerabilityId: v(1),
          sessionId: ONE,
          pairing: new SweepPairing({
            constellationId: CID,
            taskId: SR,
            worker: SR1,
            harness: "claude",
            model: "claude-mythos-5-2",
            pairs: 2,
            partitioned: false,
          }),
          evidence: null,
          suggestedFix: "PUBLISHED ROUND 1 LEGACY SUGGESTION",
          fix: null,
          links: [],
        }),
      ]);
      yield* finish(ONE);
      yield* rest;

      const seen = yield* (yield* Vulnerabilities).seenIn(
        LEAD,
        WS,
        VulnerabilityCheckout.cases.All.make({})
      );

      expect(seen.book.vulnerabilities.get(v(1))?.suggestedFix).toBe(
        "PUBLISHED ROUND 1 LEGACY SUGGESTION"
      );
    })
  ));

/** A tool of the Polaris MCP as `sessionId` calls it, through the real service. */
const toolOf = (sessionId: SessionId) =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const tools = vulnerabilityTools(
      { sessionId, ids: idempotency() },
      { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
    );

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(async () => {
        const result = await tools.find((tool) => tool.name === name)!.call(input);

        return result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
      });
  });

test("R2: the Lead in the Workspace directory reads and writes a running Round's record there as an id nothing holds", () =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, true);

      yield* setup;
      yield* start(ONE);
      yield* record(ONE, "Published finding", "src/published.ts");
      yield* finish(ONE);
      yield* rest;
      yield* start(TWO);
      yield* record(TWO, "Sibling's unpublished finding", "src/new.ts");
      const lead = yield* toolOf(LEAD);
      const listing = yield* lead("vulnerabilities", {});

      for (const [tool, extra] of [
        ["vulnerabilities", {}],
        ["vulnerability_record", { fix: { note: "Patched" } }],
      ] as const) {
        const planted = yield* lead(tool, { id: "V-2", ...extra });
        const missing = yield* lead(tool, { id: "V-77", ...extra });

        expect(planted).toStartWith("E-UNKNOWN");
        expect(planted).toBe(missing.replaceAll("V-77", "V-2"));
      }

      expect(listing).toContain("Published finding");
      expect(listing).not.toContain("Sibling's unpublished finding");
      expect(listing).not.toContain("V-2");
      // The user's Clients still read the stored rows.
      const stored = yield* (yield* Vulnerabilities).book(WS);

      expect(stored.vulnerabilities.get(v(2))?.title).toBe("Sibling's unpublished finding");
    })
  ));

test("R1 finding 8: a fix and a dismissal proposal written from another checkout name the book they came from", () =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, false);

      yield* setup;
      yield* start(ONE);
      yield* record(ONE, "First flaw", "src/one.ts");
      yield* record(ONE, "Second flaw", "src/two.ts");
      yield* finish(ONE);
      yield* rest;

      const proposal = VulnerabilityCommand.Update({
        vulnerabilityId: v(2),
        evidence: null,
        suggestedFix: null,
        fix: null,
        proposeDismissal: { reason: "false-positive", note: "Not reachable" },
        links: [],
      });

      expect(refusal(yield* homeWrite(LEAD, updateOn(v(1), { fix: "Patched" }), v(1)))).toBeNull();
      expect(refusal(yield* homeWrite(LEAD, proposal, v(2)))).toBeNull();

      const stored = (yield* (yield* Vulnerabilities).selected(
        WS,
        VulnerabilityCheckout.cases.All.make({})
      )).book.vulnerabilities;

      const workspace = VulnerabilityBookKey.cases.Workspace.make({});

      expect(stored.get(v(1))?.fixes.at(-1)?.writtenFrom).toEqual(workspace);
      expect(stored.get(v(2))?.proposedDismissal?.writtenFrom).toEqual(workspace);
    })
  ));
