import { expect, test } from "bun:test";
import { CrashSignature } from "@polaris/feedback";
import { TelemetryQueryError } from "@polaris/telemetry/query";
import { Schema } from "effect";
import { createAxiomCrashSource, queryInBatches, SUMMARY_LIMIT } from "./axiom";

const DAY = "2026-12-15";

const sig = (n: number) => CrashSignature.make(n.toString(16).padStart(32, "0"));

const capError = () =>
  new TelemetryQueryError({ reason: "decode-error", message: "Axiom reached the result cap" });

test("V-462: a batch at the row cap is split, and only a signature that alone reaches it is dropped", async () => {
  const hot = sig(3);
  const signatures = [sig(1), sig(2), hot, sig(4), sig(5)];
  const dropped = new Set<CrashSignature>();

  const rows = await queryInBatches(
    signatures,
    async (batch) => {
      if (batch.includes(hot)) throw capError();

      return batch;
    },
    dropped
  );

  expect([...rows].sort()).toEqual([sig(1), sig(2), sig(4), sig(5)]);
  expect([...dropped]).toEqual([hot]);
});

test("errors other than the row cap still fail the run", async () => {
  const failure = new TelemetryQueryError({ reason: "network-error", message: "down" });

  let caught = null;

  try {
    await queryInBatches([sig(1), sig(2)], async () => Promise.reject(failure), new Set());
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

test("V-462: a full summary list and a hot signature's breakdown no longer fail the whole sync", async () => {
  const signatures = Array.from({ length: SUMMARY_LIMIT }, (_, i) => sig(i + 1));
  const hot = signatures[0];
  const seen = `${DAY}T01:00:00Z`;

  const fetcher = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const { apl } = DecodeApl(await new Request(input, init).text());
      const inBatch = signatures.filter((s) => apl.includes(`"${s}"`));

      if (apl.includes("processKind")) {
        if (hot && inBatch.includes(hot)) {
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
            Array.from({ length: 5_000 }, () => [
              hot,
              DAY,
              "0.14.0",
              "stable",
              "daemon",
              "crash-uncaught",
              1,
              1,
            ])
          );
        }

        return table(["signature"], []);
      }

      if (apl.includes("appVersion")) return table(["signature"], []);

      if (apl.includes("by signature, day")) return table(["signature"], []);

      return table(
        ["signature", "crashes", "affectedHosts", "establishedHosts", "firstSeen", "lastSeen"],
        signatures.map((s) => [s, 2, 1, 1, seen, seen])
      );
    },
    { preconnect: globalThis.fetch.preconnect }
  );

  const source = createAxiomCrashSource({
    token: "t",
    dataset: "telemetry-crashes",
    reportsDataset: "telemetry-reports",
    fetch: fetcher,
  });

  const summaries = await source.summaries(DAY);

  expect(summaries).toHaveLength(SUMMARY_LIMIT - 1);
  expect(summaries.some((s) => s.signature === hot)).toBe(false);
});
