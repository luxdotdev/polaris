/**
 * V-401, V-432 (ENG-1643, ADR 0146): only the session assigned to a pair now runs or imports
 * its Sweep. A superseded session and a Subagent under the pair are refused, and an import lands
 * on no record a hidden merge moved.
 */
import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  CommandId,
  DomainEvent,
  SessionId,
  TurnId,
  VulnerabilityCheckout,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { graphsOf, ONE, reassigned, SR1, sweeping, TWO } from "../constellation/sweeps/testing.ts";
import { LEAD, WS } from "../engine/constellation.testing.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { agent, Scenario, USER, v } from "./decider.testing.ts";
import { importInto, log, sarif } from "./import/import.testing.ts";
import { commit, legacyPairMerge, refusal, run, seeded } from "./runningRound.testing.ts";
import { as, finish, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const FIRST = agent(ONE, "codex", "gpt-6-sol");

const THIRD = SessionId.make("pair-one-again");

const SUB = SessionId.make("a-subagent");

const report = (digest: string) => sarif(log([{ word: "high" }, { word: "high" }]), digest);

const imported = (session: SessionId, digest: string) =>
  as(session, VulnerabilityCommand.Import({ report: report(digest) }));

const storedBook = Effect.gen(function* () {
  const service = yield* Vulnerabilities;

  return (yield* service.selected(WS, VulnerabilityCheckout.cases.All.make({}))).book;
});

const subagentOf = (parent: SessionId) =>
  DomainEvent.cases.SessionCreated.make({
    session: Schema.decodeSync(AgentSession)({
      ...Schema.encodeSync(AgentSession)(
        fixtureSession(SUB, WS, "claude", null, { cwd: "/code", worktreeId: null })
      ),
      subagent: {
        parentSessionId: parent,
        parentTurnId: TurnId.make("t"),
        name: SUB,
        background: false,
      },
    }),
  });

describe("V-432: a session that lost its pair's Task imports nothing for it", () => {
  test("a superseded session's import is refused and records nothing; its successor's is taken", () => {
    const s = new Scenario();

    s.graphs = graphsOf(reassigned(sweeping(), SR1, "w3", THIRD));

    expect(importInto(s, FIRST, report("late"))).toBe("E-SWEEP-ABANDONED");
    expect(s.book.sweeps.size).toBe(0);
    expect(s.book.vulnerabilities.size).toBe(0);

    expect(importInto(s, agent(THIRD, "codex", "gpt-6-sol"), report("late"))).toBeNull();
    expect(s.book.vulnerabilities.size).toBe(2);
  });

  test("an import that finds a record a hidden merge moved is refused whole", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, true);
        const service = yield* Vulnerabilities;

        yield* setup;
        yield* service.command({
          workspaceId: WS,
          caller: USER,
          commandId: CommandId.make("round-one"),
          command: VulnerabilityCommand.Import({ report: report("round-one") }),
        });
        yield* rest;
        yield* legacyPairMerge(ONE, v(2), v(1));
        const before = yield* storedBook;

        const refused = refusal(yield* Effect.result(imported(TWO, "round-two")));

        expect(refused).toMatchObject({ code: "E-WRITE-UNAVAILABLE" });
        expect(yield* storedBook).toEqual(before);
      })
    ));
});

describe("V-401: a Subagent under a pair is not the pair", () => {
  test("it can't start or import a Sweep, and the pair's own Sweep keeps running", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(1, true);

        yield* setup;
        yield* rest;
        yield* commit([subagentOf(ONE)]);
        yield* start(ONE);

        for (const attempt of [start(SUB), imported(SUB, "sub")])
          expect(refusal(yield* Effect.result(attempt))).toMatchObject({
            code: "E-SWEEP-INDEPENDENT",
            fix: "Report what you found to the session that started you; it records it in its own Sweep.",
          });

        expect([...(yield* storedBook).sweeps.values()]).toMatchObject([
          { sessionId: ONE, endedAt: null },
        ]);
        yield* record(ONE, "Flaw A", "src/a.ts");
        yield* finish(ONE);

        const book = yield* storedBook;

        expect(book.sweeps.size).toBe(1);
        expect([...book.sweeps.values()][0]?.found).toEqual([v(1)]);
      })
    ));

  test("a session whose chain can't be followed starts and imports none while a Round runs", () =>
    run(
      Effect.gen(function* () {
        yield* seeded(1, true).setup;
        yield* commit([subagentOf(SessionId.make("missing-parent"))]);

        for (const attempt of [start(SUB), imported(SUB, "orphan")])
          expect(refusal(yield* Effect.result(attempt))).toMatchObject({
            code: "E-SWEEP-INDEPENDENT",
          });

        expect((yield* storedBook).sweeps.size).toBe(0);
      })
    ));

  test("the Lead's Subagent still runs its own Sweep while the pairs run", () =>
    run(
      Effect.gen(function* () {
        yield* seeded(1, true).setup;
        yield* commit([subagentOf(LEAD)]);
        yield* start(SUB);

        expect([...(yield* storedBook).sweeps.values()]).toMatchObject([{ sessionId: SUB }]);
      })
    ));
});
