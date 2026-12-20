import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import { Effect, type Scope } from "effect";
import { createTelemetryConsent } from "./consent.ts";
import { fakeTelemetryHost, memoryStorage } from "./daemon.testing.ts";
import { writeSetting } from "./source.ts";

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

const wait = <A>(promise: () => Promise<A>) => Effect.promise(promise);

const at = Timestamp.make("2026-12-09T14:05:00.000Z");

const optedOut: ProductTelemetrySettings = {
  usageMetrics: false,
  crashReports: false,
  cpuProfiles: false,
  explicit: true,
  noticeDismissedAt: null,
};

const allOff = { ...optedOut, noticeDismissedAt: at };

describe("one choice, applied to each Host's own value", () => {
  test("opening the page with A held on defaults leaves B, explicitly off, off", async () => {
    const stored = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        const b = yield* fakeTelemetryHost("b", { setting: optedOut });
        const consent = createTelemetryConsent(memoryStorage());
        const hosts = [a.host, b.host];
        yield* wait(() => consent.read(hosts));
        yield* wait(() => consent.act(hosts, { kind: "dismiss", at }));

        return [a.stored(), b.stored()];
      })
    );

    expect(stored).toEqual([
      { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, noticeDismissedAt: at },
      { ...optedOut, noticeDismissedAt: at },
    ]);
  });

  test("one switch changes only that tier on each Host, whatever else each holds", async () => {
    const stored = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        const b = yield* fakeTelemetryHost("b", { setting: optedOut });
        const consent = createTelemetryConsent(memoryStorage());
        const action = { kind: "tier", tier: "cpuProfiles", on: true } as const;
        yield* wait(() => consent.act([a.host, b.host], action));

        return [a.stored(), b.stored()];
      })
    );

    expect(stored).toEqual([
      { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, cpuProfiles: true, explicit: true },
      { ...optedOut, cpuProfiles: true },
    ]);
  });

  test("a non-explicit Nightly Host keeps its profiles when another tier is switched", async () => {
    const nightly: TelemetryStatus = {
      state: "sending",
      reason: null,
      tiers: { usageMetrics: true, crashReports: true, cpuProfiles: true },
      lockedOff: false,
      lastReportHour: null,
      queuedReports: 0,
    };

    const result = await run(
      Effect.gen(function* () {
        const host = yield* fakeTelemetryHost("nightly", { status: nightly });
        const consent = createTelemetryConsent(memoryStorage());
        const { access } = yield* wait(() => consent.read([host.host]));
        const action = { kind: "tier", tier: "crashReports", on: false } as const;
        yield* wait(() => consent.act([host.host], action));

        return { access, stored: host.stored() };
      })
    );

    expect(result.access).toMatchObject({
      kind: "ready",
      hosts: [{ tiers: { cpuProfiles: true } }],
    });
    expect(result.stored).toEqual({
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      crashReports: false,
      cpuProfiles: true,
      explicit: true,
    });
  });
});

describe("the phone's off choice", () => {
  test("reaches a Host that was away, and one first seen after the app restarts", async () => {
    const result = await run(
      Effect.gen(function* () {
        const storage = memoryStorage();
        const online = yield* fakeTelemetryHost("online");
        const away = yield* fakeTelemetryHost("away");
        const later = yield* fakeTelemetryHost("later");
        const first = createTelemetryConsent(storage);
        yield* wait(() => first.act([online.host], { kind: "turnOff", at }));
        yield* wait(() => first.read([online.host, away.host]));
        const restarted = createTelemetryConsent(storage);
        yield* wait(() => restarted.read([later.host]));

        return [online.stored(), away.stored(), later.stored()];
      })
    );

    // A replay turns tiers off but leaves the notice its own: dismissing would release Reports.
    expect(result).toEqual([allOff, optedOut, optedOut]);
  });

  test("is replayed once: a Host turned back on elsewhere stays on", async () => {
    const result = await run(
      Effect.gen(function* () {
        const away = yield* fakeTelemetryHost("away");
        const consent = createTelemetryConsent(memoryStorage());
        yield* wait(() => consent.act([], { kind: "tier", tier: "usageMetrics", on: false }));
        yield* wait(() => consent.read([away.host]));
        const replayed = away.stored();
        yield* wait(() =>
          away.host.run((client) => writeSetting(client, DEFAULT_PRODUCT_TELEMETRY_SETTINGS))
        );
        yield* wait(() => consent.read([away.host]));

        return { replayed: replayed?.usageMetrics, after: away.stored()?.usageMetrics };
      })
    );

    expect(result).toEqual({ replayed: false, after: true });
  });

  test("an on is never replayed, and it withdraws that tier's earlier off", async () => {
    const stored = await run(
      Effect.gen(function* () {
        const away = yield* fakeTelemetryHost("away", { setting: optedOut });
        const consent = createTelemetryConsent(memoryStorage());
        yield* wait(() => consent.act([], { kind: "turnOff", at }));
        yield* wait(() => consent.act([], { kind: "tier", tier: "crashReports", on: true }));
        yield* wait(() => consent.read([away.host]));

        return away.stored();
      })
    );

    expect(stored).toEqual(optedOut);
  });
});

describe("when no Host can take the choice", () => {
  test("none connected, every Daemon too old, and a failed read are told apart", async () => {
    const kinds = await run(
      Effect.gen(function* () {
        const old = yield* fakeTelemetryHost("old", { setting: null });
        const consent = createTelemetryConsent(memoryStorage());
        const broken = { hostId: "broken", run: () => Promise.reject(new Error("dropped")) };
        const none = yield* wait(() => consent.read([]));
        const tooOld = yield* wait(() => consent.read([old.host]));
        const failed = yield* wait(() => consent.read([broken]));
        const mixed = yield* wait(() => consent.read([old.host, broken]));

        return [none, tooOld, failed, mixed].map((read) => read.access.kind);
      })
    );

    expect(kinds).toEqual(["no-host", "too-old", "failed", "failed"]);
  });
});

describe("whether a choice reached every Host (19-7)", () => {
  test("a Host that dropped the link misses it; one too old to hold the setting doesn't count", async () => {
    const answers = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        const old = yield* fakeTelemetryHost("old", { setting: null });
        const consent = createTelemetryConsent(memoryStorage());
        const broken = { hostId: "broken", run: () => Promise.reject(new Error("dropped")) };
        const action = { kind: "tier", tier: "crashReports", on: false } as const;
        const reached = yield* wait(() => consent.act([a.host, old.host], action));
        const missed = yield* wait(() => consent.act([a.host, broken], action));

        return [reached, missed];
      })
    );

    expect(answers).toEqual([true, false]);
  });
});
