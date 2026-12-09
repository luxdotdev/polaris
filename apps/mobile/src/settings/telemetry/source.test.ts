import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import { Effect, type Scope } from "effect";
import { fakeTelemetryHost } from "./daemon.testing.ts";
import { dismissed, turnedOff, withTier } from "./model.ts";
import { readHostTelemetry, readLastReport, settleSetting, writeEverywhere } from "./source.ts";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

const at = "2026-12-09T14:05:00.000Z";

const status: TelemetryStatus = {
  state: "off",
  reason: "do-not-track",
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  lockedOff: true,
  lastReportHour: null,
  queuedReports: 0,
};

describe("the productTelemetry Host Setting", () => {
  test("a switch flipped on the phone reaches every connected Host", async () => {
    const held = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        const b = yield* fakeTelemetryHost("b");
        const hosts = [a.host, b.host];
        const read = yield* Effect.promise(() => settleSetting(hosts, null));

        if (read.kind !== "ready") return [];
        yield* Effect.promise(() =>
          writeEverywhere(hosts, withTier(read.value, "cpuProfiles", true))
        );

        return [a.stored(), b.stored()];
      })
    );

    const expected = { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, cpuProfiles: true, explicit: true };
    expect(held).toEqual([expected, expected]);
  });

  test("a Host that was offline for Turn off is brought to it when it connects", async () => {
    const off = turnedOff(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at);

    const result = await run(
      Effect.gen(function* () {
        const online = yield* fakeTelemetryHost("online");
        const late = yield* fakeTelemetryHost("late");
        yield* Effect.promise(() => writeEverywhere([online.host], off));
        const access = yield* Effect.promise(() => settleSetting([online.host, late.host], off));

        return { access, late: late.stored(), writes: online.writes() };
      })
    );

    // Every tier off; its notice stays its own, since dismissing it would release Reports.
    const lateHeld = { ...off, noticeDismissedAt: null };
    expect(result).toEqual({ access: { kind: "ready", value: off }, late: lateHeld, writes: 1 });
  });

  test("a stale choice from the phone never turns a tier back on that a Host has off", async () => {
    const result = await run(
      Effect.gen(function* () {
        const elsewhere = yield* fakeTelemetryHost("elsewhere", {
          setting: turnedOff(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at),
        });

        const chosen = withTier(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, "cpuProfiles", true);
        const access = yield* Effect.promise(() => settleSetting([elsewhere.host], chosen));

        return { access, held: elsewhere.stored(), writes: elsewhere.writes() };
      })
    );

    const off = turnedOff(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at);
    expect(result).toEqual({ access: { kind: "ready", value: off }, held: off, writes: 0 });
  });

  test("dismissing the notice writes when it was dismissed", async () => {
    const stored = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        yield* Effect.promise(() =>
          writeEverywhere([a.host], dismissed(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at))
        );

        return a.stored();
      })
    );

    expect(stored?.noticeDismissedAt).toBe(Timestamp.make(at));
  });

  test("a Daemon before the setting is skipped; with none that holds it, it is unavailable", async () => {
    const result = await run(
      Effect.gen(function* () {
        const old = yield* fakeTelemetryHost("old", { setting: null });
        const current = yield* fakeTelemetryHost("current");
        const mixed = yield* Effect.promise(() => settleSetting([old.host, current.host], null));
        const none = yield* Effect.promise(() => settleSetting([old.host], null));

        return [mixed.kind, none.kind];
      })
    );

    expect(result).toEqual(["ready", "unavailable"]);
  });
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

  test("a Linked Device's preview, with its placeholder installation id, comes back as sent", async () => {
    const hour = Timestamp.make("2026-12-09T14:00:00.000Z");
    const preview = { installationId: "(shown on your computer)", views: { review: 9 } };

    const result = await run(
      Effect.flatMap(
        fakeTelemetryHost("a", {
          lastReport: { hour, sentAt: hour, report: preview },
        }),
        (h) => readLastReport(h.client)
      )
    );

    expect(result).toEqual({ kind: "report", hour, report: preview });
  });
});
