/**
 * V-407 (ENG-1416, ADR 0146): a running pair's Merge passes the same stored-row gate as a
 * non-pair's, so it never forges paired agreement and is never silently dropped by the fold.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionId, VULNERABILITY_VIEW_META, VulnerabilityCheckout } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { WS } from "../engine/constellation.testing.ts";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../mcp/tools/vulnerabilities.ts";
import { v } from "./decider.testing.ts";
import { type HiddenAction, runWorld, writeSarifFixtures } from "./noninterference.testing.ts";
import { writeUnavailable } from "./refusals.ts";
import { run, seeded } from "./runningRound.testing.ts";
import { finish, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const GENERIC = writeUnavailable();

const GENERIC_TEXT = `${GENERIC.code}: ${GENERIC.message}\nFix: ${GENERIC.fix}`;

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

describe("V-407 case 1: a sibling pair's merge cannot forge paired agreement", () => {
  test("ONE merging the V-2 TWO re-found into V-1 is refused generically and changes nothing", () =>
    run(
      Effect.gen(function* () {
        const { setup, rest } = seeded(2, true);

        yield* setup;
        // Round 1 publishes V-1 and V-2.
        yield* start(ONE);
        yield* record(ONE, "Flaw A", "src/a.ts");
        yield* record(ONE, "Flaw B", "src/b.ts");
        yield* finish(ONE);
        yield* rest;

        // Round 2 running: TWO re-finds V-2, unseen by ONE; ONE then merges V-2 into V-1.
        yield* start(TWO);
        yield* record(TWO, "Flaw B", "src/b.ts");
        yield* start(ONE);

        const one = yield* toolsFor(ONE);
        const merged = yield* one("vulnerability_record", { id: "V-2", duplicateOf: "V-1" });

        expect(merged.isError).toBe(true);
        expect(merged.text).toBe(GENERIC_TEXT);

        const stored = (yield* storedBook).vulnerabilities;

        expect(stored.get(v(2))?.mergedInto).toBeNull();
        expect(stored.get(v(1))?.merged).toEqual([]);

        // ONE's own re-find of V-1 then credits only V-1: TWO's credit stays on V-2.
        const refound = yield* one("vulnerability_record", {
          title: "Flaw A",
          severity: "high",
          locations: [{ path: "src/a.ts", startLine: 1 }],
          description: "Flaw A again.",
          attackScenario: "Same.",
          known: "V-1",
        });

        expect(refound.isError).toBe(false);

        const after = (yield* storedBook).vulnerabilities;
        const sweepsOf = (id: number) => after.get(v(id))!.credits.map((c) => String(c.sweepId));

        expect(sweepsOf(1)).not.toContain(sweepsOf(2).at(-1));
        expect(after.get(v(2))?.mergedInto).toBeNull();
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

const concurrentCases: ReadonlyArray<
  readonly [string, ReadonlyArray<HiddenAction>, { from: 2 | 3 | 5; into: 1 | 2 | 3 }]
> = [
  [
    "into a record another review confirmed Fixed",
    [{ kind: "confirm-v1", actor: "one" }],
    { from: 2, into: 1 },
  ],
  [
    "from a record another review merged away",
    [{ kind: "merge", actor: "one", from: 3, into: 2 }],
    { from: 3, into: 1 },
  ],
  [
    "from a record another review merged a record into",
    [{ kind: "merge", actor: "one", from: 3, into: 2 }],
    { from: 2, into: 1 },
  ],
  [
    "from a record another review's pair re-found",
    [{ kind: "refind", actor: "two", target: 2 }],
    { from: 2, into: 1 },
  ],
];

describe("V-407 case 2: a concurrent review's pair never commits a merge the store drops", () => {
  test.each(concurrentCases)("merging %s is refused generically", async (_, hidden, merge) => {
    const plain = await runWorld(dir!, "other-review-pair", [], [{ kind: "merge", ...merge }]);
    const world = await runWorld(dir!, "other-review-pair", hidden, [{ kind: "merge", ...merge }]);

    // Without the hidden activity the same merge applies, in the answer and in the store.
    expect(plain.answers[0]?.isError).toBe(false);
    expect(plain.stored.get(`V-${merge.into}`)?.merged).toContain(`V-${merge.from}`);

    expect(world.answers[0]?.text).toBe(GENERIC_TEXT);
    expect(world.stored.get(`V-${merge.into}`)?.merged).not.toContain(`V-${merge.from}`);
  });
});
