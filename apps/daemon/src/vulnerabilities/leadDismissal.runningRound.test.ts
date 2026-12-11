/**
 * R3 finding 1: a Lead's dismissal is decided on what the Lead may see (ADR 0146). A running
 * Round's proposals, re-finds and merges do not exist for it until the Round publishes them.
 */
import { expect, test } from "bun:test";
import {
  Actor,
  CommandId,
  DomainEvent,
  EvidenceAttachment,
  SessionId,
  VulnerabilityCheckout,
  VulnerabilityEvidence,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { unavailableSessions } from "../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { ONE } from "../constellation/sweeps/testing.ts";
import { LEAD, WS } from "../engine/constellation.testing.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { commit, run, seeded } from "./runningRound.testing.ts";
import { as, finish, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

/** A session outside every Constellation, in the Workspace directory. */
const OUTSIDER = SessionId.make("outsider");

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

/** The Lead calls `vulnerability_dismiss` on `id`; answers its text and the stored row after. */
const leadDismisses = (id: number) =>
  Effect.gen(function* () {
    const service = yield* Vulnerabilities;

    const tool = leadDismissTool(
      { sessionId: LEAD, ids: idempotency() },
      {
        ...unavailableSessions,
        vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
      }
    );

    const result = yield* Effect.promise(() =>
      tool.call({ id: `V-${id}`, reason: "false-positive", note: "Checked the driver." })
    );

    const stored = yield* service.selected(WS, VulnerabilityCheckout.cases.All.make({}));

    return {
      text: textOf(result.content)
        .map((part) => part.text)
        .join("\n"),
      stored: (n: number) => stored.book.vulnerabilities.get(v(n)),
    };
  });

/**
 * Round 1 published V-1 (ONE's find); Round 2 is running. With `outsider`, V-2 is the outsider's
 * and the pairs work in the Workspace directory beside it.
 */
const roundTwo = (outsider: boolean) =>
  Effect.gen(function* () {
    const { setup, rest } = seeded(2, outsider);

    yield* setup;
    yield* start(ONE);
    yield* record(ONE, "First flaw", "src/one.ts");
    yield* finish(ONE);

    if (outsider) {
      yield* commit([
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
            cwd: "/code",
            worktreeId: null,
          }),
        }),
      ]);
      yield* start(OUTSIDER);
      yield* record(OUTSIDER, "Outsider's flaw", "src/outside.ts");
      yield* finish(OUTSIDER);
    }

    yield* rest;
  });

test("(a) a pair's unpublished dismissal proposal is not what the Lead's dismissal records", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwo(false);
      yield* as(
        ONE,
        VulnerabilityCommand.Update({
          vulnerabilityId: v(1),
          evidence: null,
          suggestedFix: null,
          fix: null,
          proposeDismissal: { reason: "false-positive", note: "hidden" },
          links: [],
        })
      );

      const { text, stored } = yield* leadDismisses(1);

      expect(stored(1)?.status).toBe("dismissed");
      expect(stored(1)?.dismissal?.lead?.proposedBy).toBeNull();
      expect(text).not.toContain("on the proposal of session");
    })
  ));

test("(b) a running Round's re-find of another's record is no oracle: the Lead is refused as out of scope", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwo(true);
      yield* start(ONE);
      yield* record(ONE, "Outsider's flaw", "src/outside.ts");

      const { text, stored } = yield* leadDismisses(2);

      expect(text).toStartWith("E-LEAD-SCOPE");
      expect(stored(2)?.status).toBe("open");
    })
  ));

test("(c) a running Round's unpublished merge is not followed: the Lead dismisses nothing through it", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwo(true);
      yield* as(ONE, VulnerabilityCommand.Merge({ from: v(2), into: v(1) }));

      const { text, stored } = yield* leadDismisses(2);

      expect(text).toStartWith("E-LEAD-SCOPE");
      expect(stored(1)?.status).toBe("open");
    })
  ));

/** The answer a Lead gets when the stored row has moved under a running Round, whatever moved it. */
const UNAVAILABLE = "E-WRITE-UNAVAILABLE";

test("a running Round reviewing the Lead's own record refuses its dismissal, without naming the Round", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwo(true);
      yield* start(ONE);
      yield* record(ONE, "First flaw", "src/one.ts");

      const { text, stored } = yield* leadDismisses(1);

      expect(text).toStartWith(UNAVAILABLE);
      expect(text).not.toContain("SR");
      expect(stored(1)?.status).toBe("open");
    })
  ));

test("V-352 case A: a running Round's unpublished confirmation of a fix is neither overruled nor told to the Lead", () =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, false);

      yield* setup;
      yield* start(ONE);
      yield* record(ONE, "First flaw", "src/one.ts");
      yield* finish(ONE);
      yield* rest;
      const service = yield* Vulnerabilities;
      const { caller } = yield* service.agent(LEAD);

      // The Lead records a fix on V-1, in w1's book; Round 2's S-2 confirms it, unpublished.
      yield* service.command({
        workspaceId: WS,
        caller,
        home: v(1),
        commandId: CommandId.make("lead-fix"),
        command: VulnerabilityCommand.Update({
          vulnerabilityId: v(1),
          evidence: null,
          suggestedFix: null,
          fix: { commit: null, note: "Patched" },
          proposeDismissal: null,
          links: [],
        }),
      });
      yield* start(ONE);
      yield* finish(ONE, [v(1)]);
      expect(
        (yield* service.selected(
          WS,
          VulnerabilityCheckout.cases.All.make({})
        )).book.vulnerabilities.get(v(1))?.status
      ).toBe("fixed");

      const { text, stored } = yield* leadDismisses(1);

      expect(stored(1)?.status).toBe("fixed");
      // V-352 case A: no E-NOT-OPEN "V-1 is Fixed" while the Lead still sees it Open.
      expect(text).toStartWith(UNAVAILABLE);
      expect(text).not.toContain("E-NOT-OPEN");
      expect(text).not.toContain("Fixed");
    })
  ));

test("a running Round's unpublished merge of the Lead's record into another is not dismissed through", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwo(true);
      yield* as(ONE, VulnerabilityCommand.Merge({ from: v(1), into: v(2) }));

      const { text, stored } = yield* leadDismisses(1);

      expect(text).toStartWith(UNAVAILABLE);
      expect(stored(1)?.status).not.toBe("dismissed");
      expect(stored(2)?.status).toBe("open");
    })
  ));

test("V-355: a running Round's unpublished merge of an older record into the Lead's record is refused without naming the Round", () =>
  run(
    Effect.gen(function* () {
      yield* roundTwo(true);
      yield* as(ONE, VulnerabilityCommand.Merge({ from: v(2), into: v(1) }));

      const { text, stored } = yield* leadDismisses(1);

      expect(text).toStartWith(UNAVAILABLE);
      expect(text).not.toContain("SR");
      expect(stored(1)?.status).toBe("open");
    })
  ));

const userCommand = (id: string, command: VulnerabilityCommand) =>
  Vulnerabilities.use((service) =>
    service.command({
      workspaceId: WS,
      caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
      commandId: CommandId.make(id),
      command,
    })
  );

test("V-375 (a): a running Round merging a Critical/Proved outsider record into a Low/Reasoned Lead record is refused generically", () =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, true);

      yield* setup;
      yield* start(ONE);
      const low = draft("Low reasoned flaw", "low", "src/low.ts");

      yield* as(
        ONE,
        VulnerabilityCommand.Record({
          draft: low,
          fingerprints: fingerprintsOf(low, null),
          known: null,
        })
      );
      yield* finish(ONE);
      yield* commit([
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(OUTSIDER, WS, "codex", "gpt-6.2-sol", {
            cwd: "/code",
            worktreeId: null,
          }),
        }),
      ]);
      yield* start(OUTSIDER);

      const critical = {
        ...draft("Critical proved flaw", "critical", "src/crit.ts"),
        evidence: VulnerabilityEvidence.cases.Proved.make({
          attachments: [
            EvidenceAttachment.cases.Repro.make({ command: "curl /x", output: "root" }),
          ],
        }),
      };

      yield* as(
        OUTSIDER,
        VulnerabilityCommand.Record({
          draft: critical,
          fingerprints: fingerprintsOf(critical, null),
          known: null,
        })
      );
      yield* finish(OUTSIDER);
      yield* rest;

      yield* as(ONE, VulnerabilityCommand.Merge({ from: v(2), into: v(1) }));

      const { text, stored } = yield* leadDismisses(1);

      expect(text).toStartWith(UNAVAILABLE);
      expect(text).not.toContain("Critical");
      expect(text).not.toContain("Proved");
      expect(text).not.toContain("SR");
      expect(stored(1)?.status).toBe("open");
      expect(stored(2)?.status).toBe("open");
    })
  ));

test.each([
  ["Lead's record merged into user-reopened record", 1, 2, false],
  ["user-reopened record merged into Lead's record", 2, 1, false],
  ["Lead's record merged into another record that the user then dismisses and reopens", 1, 2, true],
] as const)(
  "V-375 (b): %s returns E-WRITE-UNAVAILABLE, never E-USER-REOPENED or stored-row details",
  (_name, from, into, reopenAfterMerge) =>
    run(
      Effect.gen(function* () {
        yield* roundTwo(true);

        if (!reopenAfterMerge) {
          yield* userCommand(
            "u-dismiss-v2",
            VulnerabilityCommand.Dismiss({
              vulnerabilityId: v(2),
              reason: "wont-fix",
              note: "User dismissed.",
            })
          );
          yield* userCommand("u-reopen-v2", VulnerabilityCommand.Reopen({ vulnerabilityId: v(2) }));
        }

        // Running Round 2 merges V-1 and V-2 (unpublished to the Lead).
        yield* as(ONE, VulnerabilityCommand.Merge({ from: v(from), into: v(into) }));

        if (reopenAfterMerge) {
          yield* userCommand(
            "u-dismiss-after",
            VulnerabilityCommand.Dismiss({
              vulnerabilityId: v(2),
              reason: "wont-fix",
              note: "User dismissed after hidden merge.",
            })
          );
          yield* userCommand(
            "u-reopen-after",
            VulnerabilityCommand.Reopen({ vulnerabilityId: v(2) })
          );
        }

        const { text, stored } = yield* leadDismisses(1);

        expect(text).toStartWith(UNAVAILABLE);
        expect(text).not.toContain("E-USER-REOPENED");
        expect(text).not.toContain("E-NOT-OPEN");
        expect(text).not.toContain("reopened");
        expect(text).not.toContain("V-2");
        expect(text).not.toContain("SR");
        expect(stored(into)?.status).toBe("open");
      })
    )
);
