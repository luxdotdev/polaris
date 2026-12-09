import { expect, test } from "bun:test";
import { bundledPrices } from "@polaris/client/usage";
import { Schema } from "effect";
import { axiomRecordSource } from "./axiom";
import { buildSnapshot } from "./snapshot";

const query = Schema.decodeUnknownSync(Schema.Struct({ apl: Schema.String }));

const table = (rows: ReadonlyArray<Readonly<Record<string, Schema.Json>>>) => {
  const names = Object.keys(rows[0] ?? {});

  return Response.json({
    tables: [
      {
        fields: names.map((name) => ({ name })),
        columns: names.map((name) => rows.map((row) => row[name] ?? null)),
      },
    ],
  });
};

const environment = (
  host: string,
  day: string,
  registrationDay: string | null,
  receivedDays: ReadonlyArray<string | null>
) => ({ host, day, os: "linux", performanceClass: "low", registrationDay, receivedDays });

test("Axiom receipt dates age IDs as of the counted day, not the hour in a Report", async () => {
  const old = "2026-11-30";
  const weekOld = "2026-12-01";
  const recent = "2026-12-02";
  const last = "2026-12-08";
  const tomorrow = "2026-12-09";
  const twice = ["2026-12-06", "2026-12-07"];
  const three = [...twice, last];

  const rows = [
    environment("exactly-a-week", last, weekOld, twice),
    environment("exactly-a-week", tomorrow, weekOld, [last]),
    environment("only-two-days", last, old, [...twice, null]),
    environment("only-two-days", "2026-12-05", old, twice),
    environment("only-two-days", "2026-12-04", old, twice),
    environment("third-day-tomorrow", last, old, [...twice, tomorrow]),
    environment("only-six-days-old", last, recent, three),
    environment("undated", last, null, three),
  ];

  const aplQueries: string[] = [];

  const source = axiomRecordSource(
    {
      dataset: "reports",
      token: "fake",
      fetch: async (url, init) => {
        const { apl } = query(await new Request(url, init).json());

        aplQueries.push(apl);

        return table(apl.includes("mv-expand usage") ? [] : rows);
      },
    },
    "live",
    () => new Date(`${tomorrow}T10:00:00Z`)
  );

  const records = await source.records({ first: "2026-12-01", last });

  const snapshot = await buildSnapshot(
    { ...source, records: async () => records },
    bundledPrices()
  );

  expect(records.eligibleFrom).toEqual(
    new Map([
      ["exactly-a-week", last],
      ["third-day-tomorrow", tomorrow],
      ["only-six-days-old", tomorrow],
    ])
  );
  expect(records.environment.map((row) => row.day)).not.toContain(tomorrow);
  expect(aplQueries.find((apl) => !apl.includes("mv-expand usage"))).toContain("receivedDay");
  expect(
    aplQueries.every((apl) => apl.includes('processKind == "daemon" and origin == "live"'))
  ).toBe(true);
  expect(snapshot.through).toBe(last);
  expect(snapshot.latestDayHosts).toBe(1);
  expect(snapshot.ranges["7"].headline.activeHosts).toBe(1);
});
