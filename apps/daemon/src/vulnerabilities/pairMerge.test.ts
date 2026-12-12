/**
 * V-407, V-411, V-414 (ENG-1416, ADR 0146): a running pair never merges while its Round runs.
 * One fixed answer, decided before any book is read, so a pair's merge never forges agreement,
 * never reopens or absorbs what its sibling confirmed, is no oracle of its sibling's progress,
 * and leaves no hidden merge to redirect a sibling's write.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSession,
  DomainEvent,
  SessionId,
  SweepId,
  VULNERABILITY_VIEW_META,
  VulnerabilityCheckout,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { LEAD, WS } from "../engine/constellation.testing.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { v } from "./decider.testing.ts";
import { type HiddenAction, runWorld, writeSarifFixtures } from "./noninterference.testing.ts";
import { commit, run, seeded } from "./runningRound.testing.ts";
import { finish, fix, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const FIXER = SessionId.make("round1-fixer");

const toolsFor = (sessionId: SessionId) =>
  Effect.map(Vulnerabilities.use(Effect.succeed), (service) => {
    const sessions = {
      ...unavailableSessions,
      vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
    };

    const tools = vulnerabilityTools({ sessionId, ids: idempotency() }, sessions);

    return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
      Effect.promise(async () => {
        const result = await tools.find((tool) => tool.name === name)!.call(input);

        return {
          isError: result.isError === true,
          text: textOf(result.content)
            .map((part) => part.text)
            .join("\n"),
          view: result._meta?.[VULNERABILITY_VIEW_META],
        };
      });
  });

const storedBook = Effect.gen(function* () {
  const service = yield* Vulnerabilities;

  return (yield* service.selected(WS, VulnerabilityCheckout.cases.All.make({}))).book;
});

const known = (title: string, path: string, id: string) => ({
  title,
  severity: "high",
  locations: [{ path, startLine: 10 }],
  description: `${title} again.`,
  attackScenario: "Same.",
  known: id,
});

/** Round 1 publishes V-1 (Flaw A) and V-2 (Flaw B); a fixer on its own harness fixes `fixed`. */
const published = (fixed: ReadonlyArray<number> = []) =>
  Effect.gen(function* () {
    const { setup, rest } = seeded(2, true);

    yield* setup;
    yield* commit([
      DomainEvent.cases.SessionCreated.make({
        session: fixtureSession(FIXER, WS, "opencode", "oc-1.0", {
          cwd: "/code",
          worktreeId: null,
        }),
      }),
    ]);
    yield* start(ONE);
    yield* record(ONE, "Flaw A", "src/a.ts");
    yield* record(ONE, "Flaw B", "src/b.ts");
    yield* finish(ONE);
    yield* rest;

    for (const id of fixed) yield* fix(FIXER, v(id));
  });

/** The sweeps whose credit `id` carries in the stored book. */
const creditsOf = (id: number) =>
  Effect.map(storedBook, (book) =>
    (book.vulnerabilities.get(v(id))?.credits ?? []).map((credit) => String(credit.sweepId))
  );

const expectPairRefusal = (answer: { isError: boolean; text: string }) => {
  expect(answer.isError).toBe(true);
  expect(answer.text).toStartWith("E-SWEEP-INDEPENDENT");
  expect(answer.text).not.toContain("V-");
  expect(answer.text).not.toContain("SR");
};

describe("V-407: a running pair's merge never forges agreement or reopens a sibling's confirmation", () => {
  test("case 1 order-reversed: ONE merging V-2 into V-1 before TWO touches either is refused", () =>
    run(
      Effect.gen(function* () {
        yield* published();
        yield* start(ONE);

        const one = yield* toolsFor(ONE);
        const merged = yield* one("vulnerability_record", { id: "V-2", duplicateOf: "V-1" });

        expectPairRefusal(merged);
        expect(
          (yield* one("vulnerability_record", known("Flaw A", "src/a.ts", "V-1"))).isError
        ).toBe(false);

        yield* start(TWO);
        const two = yield* toolsFor(TWO);

        expect(
          (yield* two("vulnerability_record", known("Flaw B", "src/b.ts", "V-2"))).isError
        ).toBe(false);

        // TWO's credit stays on V-2, so V-1 is found by ONE's Round-2 Sweep only.
        const stored = yield* storedBook;

        expect(stored.vulnerabilities.get(v(2))?.mergedInto).toBeNull();
        expect(yield* creditsOf(1)).toEqual(["S-1", "S-2"]);
        expect(yield* creditsOf(2)).toEqual(["S-1", "S-3"]);
      })
    ));

  test("case 2: ONE merging Open V-2 into the V-1 TWO confirmed Fixed is refused, view and store agree", () =>
    run(
      Effect.gen(function* () {
        yield* published([1]);
        yield* start(TWO);

        const two = yield* toolsFor(TWO);

        expect(
          (yield* two("sweep_finish", { clean: ["src"], notChecked: [], noLongerFinds: ["V-1"] }))
            .text
        ).toContain("V-1: Fixed");

        yield* start(ONE);
        const one = yield* toolsFor(ONE);
        const merged = yield* one("vulnerability_record", { id: "V-2", duplicateOf: "V-1" });

        expectPairRefusal(merged);

        const stored = yield* storedBook;

        expect(stored.vulnerabilities.get(v(1))).toMatchObject({ status: "fixed", merged: [] });
        expect(stored.vulnerabilities.get(v(2))?.mergedInto).toBeNull();

        const listed = (yield* one("vulnerabilities", { status: "all" })).text;

        expect(listed).toContain("V-2 · High · Reasoned · Open");
      })
    ));
});

describe("V-411: a running pair's merge answer never depends on its sibling's activity", () => {
  const answerWith = (sibling: "none" | "refind" | "confirm") =>
    run(
      Effect.gen(function* () {
        yield* published([1]);
        yield* start(TWO);
        const two = yield* toolsFor(TWO);

        if (sibling === "refind")
          yield* two("vulnerability_record", known("Flaw B", "src/b.ts", "V-2"));

        if (sibling === "confirm")
          yield* two("sweep_finish", { clean: ["src"], notChecked: [], noLongerFinds: ["V-1"] });
        yield* start(ONE);
        const one = yield* toolsFor(ONE);

        return yield* one("vulnerability_record", { id: "V-2", duplicateOf: "V-1" });
      })
    );

  test("byte-identical whether TWO re-found, confirmed or left the endpoints alone", async () => {
    const [none, refind, confirm] = await Promise.all([
      answerWith("none"),
      answerWith("refind"),
      answerWith("confirm"),
    ]);

    expectPairRefusal(none);
    expect(JSON.stringify(refind)).toBe(JSON.stringify(none));
    expect(JSON.stringify(confirm)).toBe(JSON.stringify(none));
  });
});

describe("V-411: one answer whatever the ids, for the pair and every Subagent under it", () => {
  const subagent = (id: SessionId, parent: SessionId) =>
    Effect.gen(function* () {
      // Round 2's pairs work in the Workspace root (`seeded(2, true)`).
      const session = Schema.decodeSync(AgentSession)({
        ...Schema.encodeSync(AgentSession)(
          fixtureSession(id, WS, "claude", null, { cwd: "/code", worktreeId: null })
        ),
        subagent: { parentSessionId: parent, parentTurnId: "t", name: id, background: false },
      });

      yield* commit([DomainEvent.cases.SessionCreated.make({ session })]);
    });

  test("ONE, its Subagent and an unfollowable Subagent get the same refusal for any pair of ids", () =>
    run(
      Effect.gen(function* () {
        yield* published([1]);
        yield* start(ONE);
        yield* record(ONE, "Own C", "src/c.ts");
        yield* record(ONE, "Own D", "src/d.ts");
        const helper = SessionId.make("one-helper");
        const orphan = SessionId.make("orphan-helper");

        yield* subagent(helper, ONE);
        yield* subagent(orphan, SessionId.make("missing-parent"));
        const callers = [yield* toolsFor(ONE), yield* toolsFor(helper), yield* toolsFor(orphan)];

        const ids: ReadonlyArray<readonly [string, string]> = [
          ["V-2", "V-1"],
          ["V-3", "V-4"],
          ["V-77", "V-1"],
          ["V-2", "V-78"],
        ];

        const answers = [];

        for (const call of callers)
          for (const [id, duplicateOf] of ids)
            answers.push(yield* call("vulnerability_record", { id, duplicateOf }));
        const [first] = answers;

        expectPairRefusal(first!);
        expect(first!.text).toContain("say in your Claim which repeats which");

        for (const answer of answers) expect(JSON.stringify(answer)).toBe(JSON.stringify(first));
        expect((yield* storedBook).vulnerabilities.get(v(4))?.merged).toEqual([]);
      })
    ));
});

describe("V-414: a sibling's write lands on the record it names", () => {
  test("TWO's noLongerFinds of V-2 never marks the unfixed V-1 Fixed", () =>
    run(
      Effect.gen(function* () {
        yield* published([2]);
        yield* start(ONE);
        expectPairRefusal(
          yield* (yield* toolsFor(ONE))("vulnerability_record", { id: "V-2", duplicateOf: "V-1" })
        );
        yield* start(TWO);

        const finished = yield* (yield* toolsFor(TWO))("sweep_finish", {
          clean: ["src"],
          notChecked: [],
          noLongerFinds: ["V-2"],
        });

        expect(finished.text).toContain("V-2: Fixed");

        const stored = (yield* storedBook).vulnerabilities;

        expect(stored.get(v(1))).toMatchObject({ status: "open", merged: [], fixes: [] });
        expect(stored.get(v(2))).toMatchObject({ status: "fixed", mergedInto: null });
      })
    ));

  test("a pair merge already in the log (an older Daemon) makes TWO's writes to V-2 refuse, never land on V-1", () =>
    run(
      Effect.gen(function* () {
        yield* published([2]);
        yield* start(ONE);
        const pairing = (yield* storedBook).sweeps.get(SweepId.make("S-2"))!.pairing!;

        yield* commit([
          DomainEvent.cases.VulnerabilitiesMerged.make({
            workspaceId: WS,
            from: v(2),
            into: v(1),
            reopens: false,
            sessionId: ONE,
            pairing,
          }),
        ]);
        yield* start(TWO);
        const two = yield* toolsFor(TWO);

        const writes = [
          yield* two("sweep_finish", { clean: ["src"], notChecked: [], noLongerFinds: ["V-2"] }),
          yield* two("vulnerability_record", known("Flaw B", "src/b.ts", "V-2")),
          yield* two("vulnerability_record", { id: "V-2", suggestedFix: "TWO's idea." }),
          yield* two("vulnerability_record", { id: "V-2", fix: { commit: "abc1234" } }),
        ];

        for (const write of writes) expect(write.text).toStartWith("E-WRITE-UNAVAILABLE");

        const stored = (yield* storedBook).vulnerabilities.get(v(1))!;

        expect(stored.status).toBe("open");
        expect(stored.suggestedFix).toBeNull();
        expect(stored.credits.map((c) => String(c.sweepId))).toEqual(["S-1"]);
      })
    ));
});

describe("V-411/V-420: a pair's re-find answers as if its sibling did not exist", () => {
  const refindWith = (confirmed: boolean) =>
    run(
      Effect.gen(function* () {
        yield* published([1]);
        yield* start(ONE);
        yield* start(TWO);

        if (confirmed)
          yield* (yield* toolsFor(TWO))("sweep_finish", {
            clean: ["src"],
            notChecked: [],
            noLongerFinds: ["V-1"],
          });

        const answer = yield* (yield* toolsFor(ONE))(
          "vulnerability_record",
          known("Flaw A", "src/a.ts", "V-1")
        );

        return { answer, status: (yield* storedBook).vulnerabilities.get(v(1))?.status };
      })
    );

  test("ONE's known V-1 is byte-identical with and without TWO's hidden confirmation", async () => {
    const [alone, confirmed] = await Promise.all([refindWith(false), refindWith(true)]);

    expect(alone.answer.isError).toBe(false);
    expect(JSON.stringify(confirmed.answer)).toBe(JSON.stringify(alone.answer));
    // V-420 stays: the store keeps TWO's confirmation until the Round settles.
    expect(confirmed.status).toBe("fixed");
  });
});

describe("requireSameId never fires on what a pair can see", () => {
  test("a non-pair's merge during the Round is in the pair's view, so its re-find of V-2 lands as it reads", () =>
    run(
      Effect.gen(function* () {
        yield* published();

        const merged = yield* (yield* toolsFor(LEAD))("vulnerability_record", {
          id: "V-2",
          duplicateOf: "V-1",
        });

        expect(merged.text).toStartWith("Merged V-2 into V-1.");
        yield* start(TWO);
        const two = yield* toolsFor(TWO);

        expect((yield* two("vulnerabilities", { id: "V-2" })).text).toContain("V-1");
        const refind = yield* two("vulnerability_record", known("Flaw B", "src/b.ts", "V-2"));

        expect(refind.isError).toBe(false);
        expect(yield* creditsOf(1)).toEqual(["S-1", "S-2"]);
      })
    ));
});

describe("ADR 0129 blind match: a pair's own unpublished records stay unmerged too", () => {
  test("ONE can't merge the V-2 TWO blind-matched, so TWO's credit and update stay on V-2", () =>
    run(
      Effect.gen(function* () {
        yield* published();
        yield* start(ONE);
        yield* record(ONE, "Own X", "src/x.ts");
        yield* record(ONE, "Own Y", "src/y.ts");
        yield* start(TWO);
        yield* record(TWO, "Own X", "src/x.ts");

        const one = yield* toolsFor(ONE);

        expectPairRefusal(yield* one("vulnerability_record", { id: "V-3", duplicateOf: "V-4" }));

        const two = yield* toolsFor(TWO);

        expect(
          (yield* two("vulnerability_record", { id: "V-3", suggestedFix: "TWO's idea." })).isError
        ).toBe(false);

        const stored = (yield* storedBook).vulnerabilities;

        expect(stored.get(v(3))).toMatchObject({ mergedInto: null, suggestedFix: "TWO's idea." });
        expect(stored.get(v(4))?.credits.map((c) => String(c.sweepId))).toEqual(["S-2"]);
      })
    ));
});

let dir: string | null = null;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "polaris-pair-merge-"));
  writeSarifFixtures(dir);
});

afterAll(() => {
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
});

const concurrentCases: ReadonlyArray<readonly [string, ReadonlyArray<HiddenAction>]> = [
  ["nothing", []],
  ["a confirmation of V-1", [{ kind: "confirm-v1", actor: "one" }]],
  ["a merge of V-3 into V-2", [{ kind: "merge", actor: "one", from: 3, into: 2 }]],
  ["a re-find of V-2", [{ kind: "refind", actor: "two", target: 2 }]],
];

describe("V-407/V-411: another review's pair gets the same fixed answer", () => {
  test.each(concurrentCases)("after the running Round's %s", async (_, hidden) => {
    const plain = await runWorld(
      dir!,
      "other-review-pair",
      [],
      [{ kind: "merge", from: 2, into: 1 }]
    );

    const world = await runWorld(dir!, "other-review-pair", hidden, [
      { kind: "merge", from: 2, into: 1 },
    ]);

    expectPairRefusal(world.answers[0]!);
    expect(JSON.stringify(world.answers[0])).toBe(JSON.stringify(plain.answers[0]));
    expect(world.stored.get("V-2")?.mergedInto).toBeNull();
  });
});
