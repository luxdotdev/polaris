/** Linked Risk Findings follow their Vulnerability over a real store (ENG-1096). */
import { expect, test } from "bun:test";
import type { RiskFinding, Severity, VulnerabilityId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { draft, USER, v } from "./decider.testing.ts";
import { Vulnerabilities } from "./service.ts";
import {
  as,
  FINDER,
  FINDING,
  findingNow,
  HOME,
  layerAt,
  record,
  reviewed,
  seed,
  start,
  SUMMARY,
  VERIFIER,
} from "./service.testing.ts";

const link = (vulnerabilityId: VulnerabilityId) =>
  Effect.flatMap(Vulnerabilities, (vulnerabilities) =>
    vulnerabilities.linkFinding({
      workspaceId: HOME,
      caller: VulnerabilityCaller.Daemon(),
      commandId: null,
      vulnerabilityId,
      summaryId: SUMMARY,
      findingId: FINDING,
    })
  );

const findAgain = (severity: Severity, id: VulnerabilityId) =>
  Effect.andThen(
    start(VERIFIER),
    as(
      VERIFIER,
      VulnerabilityCommand.Record({
        draft: draft("Found again", severity),
        fingerprints: [],
        known: id,
      })
    )
  );

const merge = (from: VulnerabilityId, into: VulnerabilityId) =>
  Effect.flatMap(Vulnerabilities, (vulnerabilities) =>
    vulnerabilities.command({
      workspaceId: HOME,
      caller: USER,
      commandId: null,
      command: VulnerabilityCommand.Merge({ from, into }),
    })
  );

/** V-1 and V-2, both High, and a Low Finding; then `steps`, and the Finding as it stands. */
const findingAfter = <E>(
  steps: Effect.Effect<unknown, E, EventStore | Vulnerabilities>
): Promise<RiskFinding | undefined> =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* start(FINDER);
      yield* record(FINDER, "SQL injection in the search route");
      yield* record(FINDER, "Session cookie without Secure", "src/api/session.ts");
      yield* reviewed;
      yield* steps;

      return yield* findingNow;
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

test("a later Sweep that raises the Vulnerability raises its linked Finding", async () => {
  const finding = await findingAfter(Effect.andThen(link(v(1)), findAgain("critical", v(1))));

  expect(finding).toMatchObject({ vulnerabilityId: "V-1", severity: "critical", status: "open" });
});

test("a find at a lower Severity leaves the linked Finding as high as the Vulnerability", async () => {
  const finding = await findingAfter(Effect.andThen(link(v(1)), findAgain("low", v(1))));

  expect(finding).toMatchObject({ vulnerabilityId: "V-1", severity: "high" });
});

test("a merge moves the Finding to the record kept, at its Severity, and it follows on", async () => {
  const finding = await findingAfter(
    Effect.gen(function* () {
      yield* link(v(1));
      yield* merge(v(1), v(2));
      const moved = yield* findingNow;
      expect(moved).toMatchObject({ vulnerabilityId: "V-2", severity: "high" });
      yield* findAgain("critical", v(1));
    })
  );

  expect(finding).toMatchObject({ vulnerabilityId: "V-2", severity: "critical" });
});

test("a merge into the linked record that raises it raises the Finding", async () => {
  const finding = await findingAfter(
    Effect.gen(function* () {
      yield* findAgain("critical", v(2));
      yield* link(v(1));
      yield* merge(v(2), v(1));
    })
  );

  expect(finding).toMatchObject({ vulnerabilityId: "V-1", severity: "critical" });
});

test("a Finding linked to another record since no longer follows the first", async () => {
  const finding = await findingAfter(
    Effect.gen(function* () {
      yield* link(v(1));
      yield* link(v(2));
      yield* findAgain("critical", v(1));
    })
  );

  expect(finding).toMatchObject({ vulnerabilityId: "V-2", severity: "high" });
});
