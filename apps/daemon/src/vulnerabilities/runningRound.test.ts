/**
 * An unconfined agent's reads and writes against a running Round, through the real store and
 * service (ADR 0146): nothing the Round has not published decides what it sees or is refused.
 */
import { expect, test } from "bun:test";
import {
  CommandId,
  DomainEvent,
  SessionId,
  SweepId,
  SweepPairing,
  VulnerabilityBookKey,
  VulnerabilityCheckout,
  type VulnerabilityId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { loopedReview } from "../constellation/sweeps/loop.testing.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { ONE, SR, SR1, TWO } from "../constellation/sweeps/testing.ts";
import { AT as LOOP_AT, CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { commit, pairSession, refusal, run, seeded } from "./runningRound.testing.ts";
import { AT, finish, fixtureSession, record, start } from "./service.testing.ts";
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

const OUTSIDER = SessionId.make("outsider");

/** A tool of the Polaris MCP as `sessionId` calls it, returning the full MCP result. */
const rawToolOf = (sessionId: SessionId) =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const tools = vulnerabilityTools(
      { sessionId, ids: idempotency() },
      { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
    );

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(() => tools.find((tool) => tool.name === name)!.call(input));
  });

const finishBesideRoundTwo = (roundTwoAction: "none" | "confirm" | "refind") =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, true);
      const fixer = SessionId.make("claude-fixer");

      yield* setup;
      yield* commit([
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
            cwd: "/code",
            worktreeId: null,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(fixer, WS, "claude", "claude-opus-5-5", {
            cwd: "/code",
            worktreeId: null,
          }),
        }),
      ]);
      // Round 1: ONE records V-1 in /code and finishes.
      yield* start(ONE);
      yield* record(ONE, "First flaw", "src/one.ts");
      yield* finish(ONE);
      // Round 2 starts (still running); fixer records a visible claude fix on V-1 before S-2/S-3.
      yield* rest;
      expect(refusal(yield* homeWrite(fixer, updateOn(v(1), { fix: "Patched" }), v(1)))).toBeNull();

      // Round 2 pair TWO runs S-2 in /code (unpublished while Round 2 runs).
      yield* start(TWO);

      if (roundTwoAction === "refind") yield* record(TWO, "First flaw", "src/one.ts");
      yield* finish(TWO, roundTwoAction === "confirm" ? [v(1)] : []);

      // Unconfined OUTSIDER (codex) starts S-3 and finishes with noLongerFinds: [V-1].
      const outsider = yield* rawToolOf(OUTSIDER);
      const startResult = yield* outsider("sweep_start", { scope: "src" });

      const finishResult = yield* outsider("sweep_finish", {
        clean: ["src"],
        notChecked: [],
        noLongerFinds: ["V-1"],
      });

      const readAfter = yield* outsider("vulnerabilities", { id: "V-1" });
      const stored = yield* (yield* Vulnerabilities).book(WS);

      return { startResult, finishResult, readAfter, stored };
    })
  );

test("V-362: sweep_finish noLongerFinds answers identically with and without a running Round's hidden confirmation", async () => {
  const control = await finishBesideRoundTwo("none");
  const confirmed = await finishBesideRoundTwo("confirm");
  const refound = await finishBesideRoundTwo("refind");

  const text = (result: typeof control.finishResult) =>
    result.content.map((part) => ("text" in part ? part.text : "")).join("\n");

  expect(text(control.finishResult)).toContain("made 1 Fixed");
  expect(text(control.finishResult)).toContain("V-1: Fixed, confirmed by this Sweep");
  // Hidden confirmation and hidden re-find produce the exact same MCP result (text and _meta).
  expect(JSON.stringify(confirmed.finishResult)).toBe(JSON.stringify(control.finishResult));
  expect(JSON.stringify(refound.finishResult)).toBe(JSON.stringify(control.finishResult));
  expect(JSON.stringify(confirmed.readAfter)).toBe(JSON.stringify(control.readAfter));
  expect(JSON.stringify(refound.readAfter)).toBe(JSON.stringify(control.readAfter));

  // Authoritative stored state still reflects Pair TWO's confirmation / re-find.
  expect(confirmed.stored.vulnerabilities.get(v(1))).toMatchObject({
    status: "fixed",
    fixedBy: SweepId.make("S-2"),
  });
  expect(confirmed.stored.sweeps.get(SweepId.make("S-3"))?.fixed).toEqual([]);
  expect(refound.stored.vulnerabilities.get(v(1))?.status).toBe("open");
  expect(refound.stored.sweeps.get(SweepId.make("S-3"))?.fixed).toEqual([]);
});

test.each(["confirm", "refind"] as const)(
  "V-362: once Round 2 (%s) settles and Round 3 runs, S-3's viewConfirmations never override Round 2's published outcome",
  (roundTwoAction) =>
    run(
      Effect.gen(function* () {
        const { events, firstDispatch } = loopedReview(3);

        const atRound = (list: ReadonlyArray<DomainEvent>, timestamp: string) =>
          list.map((event) =>
            Schema.decodeUnknownSync(DomainEvent)(
              JSON.parse(
                JSON.stringify(Schema.encodeSync(DomainEvent)(event)).replaceAll(LOOP_AT, timestamp)
              )
            )
          );

        // Split after Round 2's second AttemptStarted (w4), before Round 2 settles into Round 3.
        const roundTwoEnd =
          events.findIndex(
            (event) =>
              DomainEvent.guards.AttemptStarted(event) && event.attempt.worktree.endsWith("/w4")
          ) + 1;

        const fixer = SessionId.make("claude-fixer");

        yield* commit([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: "/code",
              name: "Repo",
              isGitRepo: false,
              worktreeRoot: "/tmp",
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(LEAD, WS, "codex", null, { cwd: "/code", worktreeId: null }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
              cwd: "/code",
              worktreeId: null,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(fixer, WS, "claude", "claude-opus-5-5", {
              cwd: "/code",
              worktreeId: null,
            }),
          }),
          ...pairSession(ONE, null),
          ...pairSession(TWO, null),
          ...events.slice(0, firstDispatch),
        ]);

        // Round 1: ONE records V-1 and finishes.
        yield* start(ONE);
        yield* record(ONE, "First flaw", "src/one.ts");
        yield* finish(ONE);
        // Settle Round 1 and dispatch Round 2.
        yield* commit(
          atRound(events.slice(firstDispatch, roundTwoEnd), "2098-01-01T00:00:00.000Z")
        );
        expect(
          refusal(yield* homeWrite(fixer, updateOn(v(1), { fix: "Patched" }), v(1)))
        ).toBeNull();
        // Round 2: TWO confirms or re-finds V-1; OUTSIDER finishes S-3 with viewConfirmations: [V-1].
        yield* start(TWO);

        if (roundTwoAction === "refind") yield* record(TWO, "First flaw", "src/one.ts");
        yield* finish(TWO, roundTwoAction === "confirm" ? [v(1)] : []);

        const outsider = yield* rawToolOf(OUTSIDER);

        yield* outsider("sweep_start", { scope: "src" });
        yield* outsider("sweep_finish", {
          clean: ["src"],
          notChecked: [],
          noLongerFinds: ["V-1"],
        });

        // Settle Round 2 and dispatch Round 3: seenBook now replays S-2 and S-3 under Round 3.
        yield* commit(atRound(events.slice(roundTwoEnd), "2099-01-01T00:00:00.000Z"));

        const seen = yield* (yield* Vulnerabilities).seenBy(OUTSIDER, WS);

        if (roundTwoAction === "confirm")
          expect(seen.vulnerabilities.get(v(1))).toMatchObject({
            status: "fixed",
            fixedBy: SweepId.make("S-2"),
          });
        else expect(seen.vulnerabilities.get(v(1))?.status).toBe("open");

        expect(seen.sweeps.get(SweepId.make("S-3"))?.fixed).toEqual([]);
      })
    )
);
