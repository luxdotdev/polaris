/** The benchmark itself, at its smallest: every way of opening the app still ends live. */
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { relayBinary } from "@polaris/relay/testing/binary";
import { CellsJson } from "./job.ts";
import { SCENARIOS } from "./scenarios.ts";

// Built as the file loads, so the test's timeout never pays for a cold build.
const RELAY = relayBinary();

const Written = Schema.fromJsonString(Schema.Struct({ cells: Schema.Unknown }));

test("every scenario ends with its Hosts live and its Snapshot in", async () => {
  const json = join(mkdtempSync(join(tmpdir(), "polaris-go-live-")), "result.json");

  const child = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "main.ts"),
      ...["--samples", "1", "--hosts", "1", "--rtt", "0", "--json", json],
    ],
    {
      // A test measures nothing, so it doesn't wait for the Host's bench lease.
      env: {
        ...process.env,
        POLARIS_RELAY_BIN: RELAY,
        POLARIS_LEASE_HELD: "bench",
        POLARIS_LEASE_LOCAL: "bench",
      },
      stdout: "ignore",
      stderr: "inherit",
    }
  );

  expect(await child.exited).toBe(0);
  const { cells } = Schema.decodeUnknownSync(Written)(await Bun.file(json).text());
  const measured = Schema.decodeUnknownSync(CellsJson)(JSON.stringify(cells));

  expect(measured.map(({ scenario }) => scenario)).toEqual(SCENARIOS.map(({ name }) => name));

  for (const { samples } of measured) {
    expect(samples).toHaveLength(1);
    expect(samples[0]?.snapshotMs).toBeGreaterThan(0);
  }
}, 120_000);
