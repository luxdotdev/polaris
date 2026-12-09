import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import { Effect, Exit, type Scope } from "effect";
import { fakeTelemetryHost } from "./daemon.testing.ts";
import { dismissed, withTier } from "./model.ts";
import { readHostTelemetry, readLastReport, readSetting, writeSetting } from "./source.ts";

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

describe("the productTelemetry Client Setting through a Host", () => {
  test("a switch the phone flips is what the Desktop App then holds", async () => {
    const stored = await run(
      Effect.gen(function* () {
        const host = yield* fakeTelemetryHost();
        const before = yield* readSetting(host.client);
        yield* writeSetting(host.client, withTier(before, "cpuProfiles", true));

        return host.stored();
      })
    );

    expect(stored).toEqual({
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      cpuProfiles: true,
      explicit: true,
    });
  });

  test("dismissing the notice writes when it was dismissed", async () => {
    const at = "2026-12-09T14:05:00.000Z";

    const stored = await run(
      Effect.gen(function* () {
        const host = yield* fakeTelemetryHost();
        yield* writeSetting(host.client, dismissed(yield* readSetting(host.client), at));

        return host.stored();
      })
    );

    expect(stored?.noticeDismissedAt).toBe(Timestamp.make(at));
  });

  test("without a Desktop App on the Host the setting can't be read", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const host = yield* fakeTelemetryHost({ setting: null });

        return yield* Effect.exit(readSetting(host.client));
      })
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("a Host's status", () => {
  test("a Daemon still on the stub handlers reads as needing a newer Polaris", async () => {
    const host = await run(
      Effect.flatMap(fakeTelemetryHost({ status: "not-implemented" }), (h) =>
        readHostTelemetry(h.client)
      )
    );

    expect(host).toEqual({ kind: "unsupported" });
  });

  test("an environment override comes through with its reason", async () => {
    const host = await run(
      Effect.flatMap(fakeTelemetryHost({ status }), (h) => readHostTelemetry(h.client))
    );

    expect(host).toEqual({ kind: "status", status });
  });
});

describe("the last report", () => {
  test("a Host that keeps it to its own Clients says it is elsewhere", async () => {
    const result = await run(
      Effect.flatMap(fakeTelemetryHost({ lastReport: "refused" }), (h) => readLastReport(h.client))
    );

    expect(result).toEqual({ kind: "elsewhere" });
  });

  test("a Host that shares it returns the body", async () => {
    const hour = Timestamp.make("2026-12-09T14:00:00.000Z");

    const result = await run(
      Effect.flatMap(
        fakeTelemetryHost({ lastReport: { hour, sentAt: hour, report: { views: { review: 9 } } } }),
        (h) => readLastReport(h.client)
      )
    );

    expect(result).toEqual({ kind: "report", hour, report: { views: { review: 9 } } });
  });
});
