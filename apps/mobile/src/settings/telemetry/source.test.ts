import { describe, expect, test } from "bun:test";
import { type TelemetryStatus, Timestamp } from "@polaris/protocol";
import { Effect, type Scope } from "effect";
import { fakeTelemetryHost } from "./daemon.testing.ts";
import { readHostTelemetry, readLastReport, readSettingOf } from "./source.ts";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

const status: TelemetryStatus = {
  state: "off",
  reason: "do-not-track",
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  lockedOff: true,
  lastReportHour: null,
  queuedReports: 0,
};

test("a Daemon before the setting reads as too old, not as off", async () => {
  const reading = await run(
    Effect.flatMap(fakeTelemetryHost("old", { setting: null }), (h) => readSettingOf(h.client))
  );

  expect(reading).toEqual({ kind: "too-old" });
});

describe("a Host's status", () => {
  test("a Daemon still on the stub handlers reads as needing a newer Polaris", async () => {
    const host = await run(
      Effect.flatMap(fakeTelemetryHost("a", { status: "not-implemented" }), (h) =>
        readHostTelemetry(h.client)
      )
    );

    expect(host).toEqual({ kind: "unsupported" });
  });

  test("an environment override comes through with its reason", async () => {
    const host = await run(
      Effect.flatMap(fakeTelemetryHost("a", { status }), (h) => readHostTelemetry(h.client))
    );

    expect(host).toEqual({ kind: "status", status });
  });
});

describe("the last report", () => {
  test("a Host that refuses a Linked Device says it is elsewhere", async () => {
    const result = await run(
      Effect.flatMap(fakeTelemetryHost("a", { lastReport: "refused" }), (h) =>
        readLastReport(h.client)
      )
    );

    expect(result).toEqual({ kind: "elsewhere" });
  });

  test.each([
    ["sent", Timestamp.make("2026-12-09T14:02:00.000Z")],
    ["queued", null],
  ])("a Linked Device's preview keeps when it was sent: %s", async (_, sentAt) => {
    const hour = Timestamp.make("2026-12-09T14:00:00.000Z");
    const preview = { installationId: "(shown on your computer)", views: { review: 9 } };

    const result = await run(
      Effect.flatMap(
        fakeTelemetryHost("a", {
          lastReport: { hour, sentAt, report: preview },
        }),
        (h) => readLastReport(h.client)
      )
    );

    expect(result).toEqual({ kind: "report", hour, sentAt, report: preview });
  });
});
