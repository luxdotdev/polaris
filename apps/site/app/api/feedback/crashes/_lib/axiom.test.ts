import { expect, test } from "bun:test";
import { CrashSignature } from "@polaris/feedback";
import { TelemetryQueryError } from "@polaris/telemetry/query";
import { Schema } from "effect";
import { createAxiomCrashSource, queryInBatches, SUMMARY_LIMIT, TRUNCATED_LIMIT } from "./axiom";
import { crashIssueUuid } from "./format";
import { syncDailyCrashes } from "./sync";
import { fakeTracker } from "./test-fixtures";

const DAY = "2026-12-15";

const sig = (n: number) => CrashSignature.make(n.toString(16).padStart(32, "0"));

const capError = () =>
  new TelemetryQueryError({ reason: "decode-error", message: "Axiom reached the result cap" });

test("V-462: a batch at the row cap is split, and only a signature that alone reaches it is cut", async () => {
  const hot = sig(3);
  const signatures = [sig(1), sig(2), hot, sig(4), sig(5)];

  const rows = await queryInBatches<string>(
    signatures,
    async (batch) => {
      if (batch.includes(hot)) throw capError();

      return batch;
    },
    async (signature) => [`cut ${signature}`]
  );

  expect([...rows].sort()).toEqual([sig(1), sig(2), sig(4), sig(5), `cut ${hot}`]);
});

test("errors other than the row cap still fail the run", async () => {
  const failure = new TelemetryQueryError({ reason: "network-error", message: "down" });

  let caught = null;

  try {
    await queryInBatches(
      [sig(1), sig(2)],
      async () => Promise.reject(failure),
      async () => []
    );
  } catch (error) {
    caught = error;
  }

  expect(caught).toBe(failure);
});

const DecodeApl = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ apl: Schema.String }))
);

function table(fields: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<unknown>>) {
  return Response.json({
    status: { isPartial: false },
    tables: [
      {
        fields: fields.map((name) => ({ name })),
        columns: fields.map((_, i) => rows.map((row) => row[i])),
      },
    ],
  });
}

interface Crash {
  readonly signature: CrashSignature;
  readonly establishedHosts: number;
  /** Distinct version, process and tag combinations reported per day. */
  readonly combinations?: number;
  /** Rows of registration days, most Hosts first. */
  readonly registeredDays?: number;
  /** Signatures each of its Hosts reported in the window, this one included. */
  readonly reported?: number;
}

const DAYS = ["2026-12-14", DAY];

const numberIn = (apl: string, pattern: RegExp) => Number(pattern.exec(apl)?.[1]);

/** Answers the cron's queries over `crashes`, honouring their signature filter, floor and limit. */
function fakeAxiom(crashes: ReadonlyArray<Crash>) {
  const answer = (apl: string) => {
    const filter = /\| where signature in \((.*)\)/.exec(apl)?.[1];
    const matching = crashes.filter((crash) => !filter || filter.includes(crash.signature));
    const limit = numberIn(apl, /\| limit (\d+)$/);
    const from = /_time >= datetime\((\d{4}-\d{2}-\d{2})/.exec(apl)?.[1] ?? "";
    const until = /_time < datetime\((\d{4}-\d{2}-\d{2})/.exec(apl)?.[1] ?? "";
    const days = DAYS.filter((day) => day >= from && day < until);
    const seen = (day: string) => `${day}T01:00:00Z`;

    if (apl.includes("make_set(key)")) {
      return table(
        ["key", "registered", "hosts"],
        matching
          .flatMap(({ signature, registeredDays = 1 }) =>
            Array.from({ length: registeredDays }, (_, i) => [
              `${signature}|stable|0.14.0`,
              20_000 + i,
              1,
            ])
          )
          .slice(0, limit)
      );
    }

    if (apl.includes("processKind")) {
      return table(
        [
          "signature",
          "day",
          "appVersion",
          "channel",
          "processKind",
          "tag",
          "crashes",
          "affectedHosts",
        ],
        matching
          .flatMap(({ signature, combinations = 1 }) =>
            days.flatMap((day) =>
              Array.from({ length: combinations }, (_, i) => [
                signature,
                day,
                `0.14.${i}`,
                "stable",
                "daemon",
                "crash-uncaught",
                1,
                1,
              ])
            )
          )
          .slice(0, limit)
      );
    }

    if (apl.includes("appVersion")) {
      return table(
        ["signature", "appVersion", "channel", "crashes", "affectedHosts", "establishedHosts"],
        matching.map((c) => [c.signature, "0.14.0", "stable", 9, 9, c.establishedHosts])
      );
    }

    if (apl.includes("by signature, day")) {
      return table(
        ["signature", "day", "crashes", "affectedHosts", "firstSeen", "lastSeen"],
        matching.flatMap((c) => days.map((day) => [c.signature, day, 9, 9, seen(day), seen(day)]))
      );
    }

    if (apl.includes("weight = sum(share)")) {
      const weightOf = ({ registeredDays = 1, reported = 1 }: Crash) => registeredDays / reported;
      const hosts = numberIn(apl, /establishedHosts >= (\d+)/) || 1;
      const daysFloor = numberIn(apl, /registrationDays >= (\d+)/) || 0;

      return table(
        ["signature", "weight"],
        matching
          .filter((c) => c.establishedHosts >= hosts && (c.registeredDays ?? 1) >= daysFloor)
          .sort((a, b) => weightOf(b) - weightOf(a) || b.establishedHosts - a.establishedHosts)
          .slice(0, limit)
          .map((c) => [c.signature, weightOf(c)])
      );
    }

    return table(
      ["signature", "crashes", "affectedHosts", "establishedHosts", "firstSeen", "lastSeen"],
      matching
        .slice(0, limit)
        .map((c) => [c.signature, 18, 9, c.establishedHosts, seen(DAY), seen(DAY)])
    );
  };

  return createAxiomCrashSource({
    token: "t",
    dataset: "telemetry-crashes",
    reportsDataset: "telemetry-reports",
    fetch: Object.assign(
      async (input: string | URL | Request, init?: RequestInit) =>
        answer(DecodeApl(await new Request(input, init).text()).apl),
      { preconnect: globalThis.fetch.preconnect }
    ),
  });
}

const request = {
  endDay: DAY,
  windowDays: 8,
  minHostsToOpen: 3,
  minRegistrationDays: 1,
  tracked: [],
};

const junk = (count: number, establishedHosts: number) =>
  Array.from({ length: count }, (_, i) => ({ signature: sig(i + 1), establishedHosts }));

test("V-485/V-489: signatures with an issue are returned however much junk outranks them", async () => {
  const open = sig(9_001);

  const source = fakeAxiom([
    ...junk(SUMMARY_LIMIT + 50, 20),
    { signature: open, establishedHosts: 0 },
  ]);

  const found = await source.summaries({
    ...request,
    tracked: [{ signature: open, canceled: false }],
  });

  expect(found.find((summary) => summary.signature === open)?.days).toHaveLength(2);
  expect(found).toHaveLength(SUMMARY_LIMIT + 1);
});

test("V-489: canceled junk gives up its places to signatures without an issue", async () => {
  const canceled = junk(SUMMARY_LIMIT, 20);
  const real = sig(9_002);
  const source = fakeAxiom([...canceled, { signature: real, establishedHosts: 4 }]);

  const found = await source.summaries({
    ...request,
    tracked: canceled.map(({ signature }) => ({ signature, canceled: true })),
  });

  expect(found.map((summary) => summary.signature)).toEqual([real]);
});

test("V-489: a signature that couldn't open an issue takes no place", async () => {
  const source = fakeAxiom([
    ...junk(10, 2),
    { signature: sig(9_008), establishedHosts: 50, registeredDays: 2 },
    { signature: sig(9_003), establishedHosts: 3, registeredDays: 3 },
  ]);

  const found = await source.summaries({ ...request, minRegistrationDays: 3 });

  expect(found.map((summary) => summary.signature)).toEqual([sig(9_003)]);
});

test("V-488: a signature alone at the row cap keeps its counts and the top rows of every day", async () => {
  const hot = sig(9_004);
  const calm = sig(9_005);

  const source = fakeAxiom([
    { signature: hot, establishedHosts: 5, combinations: 4_000 },
    { signature: calm, establishedHosts: 4 },
  ]);

  const [first, second] = await source.summaries(request);

  expect(first).toMatchObject({ signature: hot, crashes: 18, establishedHosts: 5 });
  expect(first?.days.map((d) => [d.day, d.crashes, d.breakdowns.length, d.truncated])).toEqual(
    DAYS.map((day) => [day, 9, TRUNCATED_LIMIT, true])
  );
  expect(second?.days.map((d) => [d.breakdowns.length, d.truncated])).toEqual([
    [1, false],
    [1, false],
  ]);
});

test("V-487: each signature carries the days its established Hosts registered, even past the row cap", async () => {
  const busy = sig(9_006);
  const calm = sig(9_007);

  const source = fakeAxiom([
    { signature: busy, establishedHosts: 9, registeredDays: 6_000 },
    { signature: calm, establishedHosts: 4, registeredDays: 2 },
  ]);

  const [first, second] = await source.summaries(request);

  expect(first?.registrations).toHaveLength(TRUNCATED_LIMIT);
  expect(second?.registrations).toEqual([
    { appVersion: "0.14.0", channel: "stable", day: 20_000 },
    { appVersion: "0.14.0", channel: "stable", day: 20_001 },
  ]);
});

test("V-489: Hosts that spread their reports over junk signatures can't keep a real crash from opening", async () => {
  const real = sig(9_009);

  // 200 signatures on 20 Hosts each is 100 Hosts at the crash limit: 40 signatures a window.
  const flood = junk(SUMMARY_LIMIT, 20).map((crash) => ({
    ...crash,
    registeredDays: 20,
    reported: 40,
  }));

  const { tracker, created } = fakeTracker();

  await syncDailyCrashes({
    day: DAY,
    crashes: fakeAxiom([...flood, { signature: real, establishedHosts: 19, registeredDays: 4 }]),
    isReleased: async () => true,
    tracker,
  });

  expect(created[0]?.id).toBe(crashIssueUuid(real));
});
