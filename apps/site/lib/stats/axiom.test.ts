import { expect, test } from "bun:test";
import { bundledPrices } from "@polaris/client/usage";
import { emptyHistogram, HISTOGRAM_SPECS } from "@polaris/telemetry";
import { Schema } from "effect";
import { axiomActiveHosts, axiomSnapshotSource } from "./axiom";
import { countQueries, gateApl, rangeHostsApl, ROW_LIMIT, usageApl } from "./axiom-apl";
import { PUBLIC_STATS } from "./floor";
import { buildSnapshot } from "./snapshot";

const query = Schema.decodeUnknownSync(
  Schema.Struct({ apl: Schema.String, startTime: Schema.String, endTime: Schema.String })
);

const table = (rows: ReadonlyArray<Readonly<Record<string, Schema.Json>>>, isPartial = false) => {
  const names = Object.keys(rows[0] ?? {});

  return Response.json({
    status: { isPartial },
    tables: [
      {
        fields: names.map((name) => ({ name })),
        columns: names.map((name) => rows.map((row) => row[name] ?? null)),
      },
    ],
  });
};

const through = "2026-12-08";

const now = new Date("2026-12-09T10:00:00Z");

const sampleUsage = {
  day: through,
  model: "gpt-6.2-sol",
  harness: "codex",
  sessionStart: "interactive",
  eligible: true,
  turns: 4,
  inputTokens: 25,
  outputTokens: 120,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  tokensPerSec: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds).counts,
  ttftMs: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds).counts,
};

const sampleCounts = [
  { day: through, metric: "active", label: "", secondary: "", hosts: 99 },
  { day: through, metric: "model", label: "gpt-6.2-sol", secondary: "", hosts: 24 },
];

const finalPipeline = (apl: string) => apl.slice(apl.lastIndexOf(";\n") + 2);

const dailyReply = (apl: string) => {
  if (!apl.includes(`_time < datetime(2026-12-09T00:00:00Z)`)) return table([]);

  const pipeline = finalPipeline(apl);

  if (pipeline.includes("| project day, model =")) return table([sampleUsage]);

  return table(
    sampleCounts.filter(({ metric }) =>
      pipeline.startsWith("Support\n")
        ? metric === "model"
        : pipeline.includes('metric = "active"') && metric === "active"
    )
  );
};

const reusedJoinedLets = (apl: string): ReadonlyArray<string> => {
  const stages = apl.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "").split(";\n");
  const joined: Array<string> = [];

  return stages.flatMap((stage, index) => {
    const [, name, body] = /^let (\w+) = ([\s\S]*)$/.exec(stage) ?? [];

    if (name === undefined || body === undefined) return [];

    if (
      !/\| join\b/.test(body) &&
      !joined.some((source) => new RegExp(`\\b${source}\\b`).test(body))
    ) {
      return [];
    }

    joined.push(name);
    const rest = stages.slice(index + 1).join("\n");

    return Array.from(rest.matchAll(new RegExp(`\\b${name}\\b`, "g"))).length > 1 ? [name] : [];
  });
};

test("the Axiom snapshot reads day/label totals, preserves exact range Host counts and folds under-floor usage", async () => {
  const daily: Array<ReturnType<typeof query>> = [];

  const source = axiomSnapshotSource({
    dataset: "reports",
    token: "fake",
    fetch: async (url, init) => {
      const request = query(await new Request(url, init).json());
      const { apl } = request;

      if (finalPipeline(apl).includes("periods")) return table([{ label: "7", hosts: 42 }]);

      if (finalPipeline(apl).endsWith("| summarize hosts = count()")) return table([{ hosts: 25 }]);
      daily.push(request);

      return dailyReply(apl);
    },
  });

  const snapshot = await buildSnapshot(source, bundledPrices(), PUBLIC_STATS, now);

  expect(daily).toHaveLength(84);
  expect(
    daily.filter(({ apl }) => finalPipeline(apl).includes("| project day, model ="))
  ).toHaveLength(12);
  expect(daily.every(({ apl }) => finalPipeline(apl).endsWith(`| limit ${ROW_LIMIT}`))).toBe(true);
  expect(daily.every(({ startTime }) => startTime === "2026-06-11T00:00:00Z")).toBe(true);
  expect(daily.some(({ apl }) => apl.includes("_time >= datetime(2026-06-12T00:00:00Z)"))).toBe(
    true
  );
  expect(
    daily.every(
      ({ apl }) =>
        finalPipeline(apl).split("\n").at(-2)?.includes("host") === false ||
        finalPipeline(apl).split("\n").at(-2)?.endsWith(", hosts")
    )
  ).toBe(true);
  expect(snapshot.latestDayHosts).toBe(25);
  expect(snapshot.ranges["7"].headline.activeHosts).toBe(42);
  expect(snapshot.ranges["7"].headline.outputTokens).toBe(120);
  expect(
    snapshot.ranges["7"].speed.map(({ group, outputTokens }) => [group, outputTokens])
  ).toEqual([["Other", 120]]);
  expect(snapshot.models).toEqual({});
});

const dayWindow = { first: through, last: through };

test.each([
  ["usage", () => usageApl("reports", dayWindow, PUBLIC_STATS)],
  ["range hosts", () => rangeHostsApl("reports", dayWindow, PUBLIC_STATS)],
  ["gate", () => gateApl("reports", through, "live")],
] as const)("public %s uses numeric UTC days for the registration-age aggregate", (_, build) => {
  const apl = build();

  expect(apl).toContain(
    'registered = max(datetime_diff("day", registeredDay, datetime(1970-01-01)))'
  );
  expect(apl).toContain(
    'ageDay = datetime_add("day", toint(registered) + 7, datetime(1970-01-01))'
  );
});

test.each([PUBLIC_STATS.floor, 0])(
  "stats days come from the stored timestamp (floor %i)",
  (floor) => {
    const options = { ...PUBLIC_STATS, floor };

    for (const apl of [
      usageApl("reports", dayWindow, options),
      ...countQueries("reports", dayWindow, options).map(({ apl }) => apl),
      rangeHostsApl("reports", dayWindow, options),
      gateApl("reports", through, "live"),
    ]) {
      expect(apl).not.toMatch(/["']hour["']/);
      expect(apl).toContain('day = format_datetime(_time, "yyyy-MM-dd")');
    }
  }
);

test.each([PUBLIC_STATS.floor, 0])(
  "latest environment excludes eligibility from arg_max (floor %i)",
  (floor) => {
    const apl = countQueries("reports", dayWindow, { ...PUBLIC_STATS, floor }).find(
      ({ name }) => name === (floor === 0 ? "combined" : "environment")
    )?.apl;

    expect(apl).toMatch(
      /\| summarize arg_max\(_time, os, class\) by day, host\n(?:\| join kind=leftouter \(Eligible\) on host\n)?\| extend eligible = /
    );
  }
);

test.each([PUBLIC_STATS.floor, 0])(
  "a joined let or its descendants aren't reused (floor %i)",
  (floor) => {
    const options = { ...PUBLIC_STATS, floor };
    const queries = countQueries("reports", dayWindow, options);

    expect(queries.map(({ name }) => name)).toEqual(
      floor === 0
        ? ["combined"]
        : ["support", "active", "preference", "harnessMix", "harnessReach", "environment"]
    );

    for (const { apl } of [
      ...queries,
      { apl: usageApl("reports", dayWindow, options) },
      { apl: rangeHostsApl("reports", dayWindow, options) },
      { apl: gateApl("reports", through, "live") },
    ]) {
      expect(reusedJoinedLets(apl)).toEqual([]);
    }
  }
);

test("the isolated last-day query uses receipt evidence and rejects a partial count", async () => {
  const apl = gateApl("reports", through, "live");

  expect(apl).toContain(
    'column_ifexists("processKind", "") == "daemon" and column_ifexists("origin", "") == "live"'
  );
  expect(apl).toContain('column_ifexists("registrationDay", "")');
  expect(apl).toContain('column_ifexists("receivedDay", "")');
  expect(apl).toContain("make_set(receiptDay)");
  expect(apl).toContain("todatetime(sorted[2])");
  await Promise.resolve(
    expect(
      axiomActiveHosts(
        {
          dataset: "reports",
          token: "fake",
          fetch: async () => table([{ hosts: 25 }], true),
        },
        through,
        "live"
      )
    ).rejects.toThrow("not final")
  );
});

test("one incomplete count branch rejects the entire snapshot", async () => {
  const source = axiomSnapshotSource({
    dataset: "reports",
    token: "fake",
    fetch: async (url, init) => {
      const { apl } = query(await new Request(url, init).json());

      const cappedChunk =
        apl.includes(`_time < datetime(2026-11-24T00:00:00Z)`) &&
        finalPipeline(apl).includes('metric = "harnessReach"');

      return cappedChunk ? table([], true) : table([]);
    },
  });

  await Promise.resolve(
    expect(buildSnapshot(source, bundledPrices(), PUBLIC_STATS, now)).rejects.toThrow("not final")
  );
});
