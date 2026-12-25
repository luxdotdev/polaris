import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_CAPABILITY,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import { Effect, type Scope } from "effect";
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import { createTelemetryConsent, type TelemetryConsent } from "./consent.ts";
import { fakeTelemetryHost, memoryStorage } from "./daemon.testing.ts";
import { pageRelease, type SettingAccess } from "./model.ts";
import { createTelemetrySetting, hostRowsOf, type TelemetrySettingStore } from "./setting.ts";
import { type SettingView, settingViewOf } from "./settingMachine.ts";
import { eventually, WAITING_TEST_MS } from "../../waiting.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

const shows = (setting: TelemetrySettingStore, what: string, ok: (view: SettingView) => boolean) =>
  Effect.promise(() => eventually(what, () => ok(settingViewOf(setting.get()))));

const read = (setting: TelemetrySettingStore) =>
  shows(setting, "the Host's setting is read", (view) => view.access.kind === "ready");

const at = Timestamp.make("2026-12-09T14:05:00.000Z");

describe("the setting run against the Hosts (19-7)", () => {
  test("two switches flipped before the first write lands both stick (traced)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        const setting = createTelemetrySetting(createTelemetryConsent(memoryStorage()));

        setting.follow([a.host], "a:1");
        yield* read(setting);
        setting.act({ kind: "tier", tier: "crashReports", on: false });
        setting.act({ kind: "tier", tier: "usageMetrics", on: false });
        yield* shows(setting, "both writes ended", (view) => !view.saving);

        return { stored: a.stored(), view: settingViewOf(setting.get()) };
      })
    );

    expect([result.stored?.crashReports, result.stored?.usageMetrics]).toEqual([false, false]);
    expect(result.view).toMatchObject({
      saving: false,
      saveFailed: false,
      access: { kind: "ready", hosts: [{ tiers: { crashReports: false, usageMetrics: false } }] },
    });
  });

  test("a write a Host didn't take says so, and the switch shows what the Host has", async () => {
    const view = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a");
        const real = createTelemetryConsent(memoryStorage());

        // The Host answers reads, and drops the link on the write.
        const consent: TelemetryConsent = { read: real.read, act: async () => false };
        const setting = createTelemetrySetting(consent);

        setting.follow([a.host], "a:1");
        yield* read(setting);
        setting.act({ kind: "tier", tier: "crashReports", on: false });
        yield* shows(setting, "the write ended", (view) => !view.saving);

        return settingViewOf(setting.get());
      })
    );

    expect(view).toMatchObject({
      saveFailed: true,
      access: { kind: "ready", hosts: [{ tiers: { crashReports: true } }] },
    });
  });

  test("a read that started before a choice can't undo it when it answers late", async () => {
    const reads: Array<PromiseWithResolvers<Awaited<ReturnType<TelemetryConsent["read"]>>>> = [];
    const writes: Array<PromiseWithResolvers<boolean>> = [];

    const consent: TelemetryConsent = {
      read: () => {
        const reply = Promise.withResolvers<Awaited<ReturnType<TelemetryConsent["read"]>>>();

        reads.push(reply);

        return reply.promise;
      },
      act: () => {
        const reply = Promise.withResolvers<boolean>();

        writes.push(reply);

        return reply.promise;
      },
    };

    const host = (crashReports: boolean): SettingAccess => ({
      kind: "ready",
      hosts: [
        {
          hostId: "a",
          setting: { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, crashReports },
          tiers: { usageMetrics: true, crashReports, cpuProfiles: false },
        },
      ],
    });

    const setting = createTelemetrySetting(consent);

    const crashOn = () => {
      const { access } = settingViewOf(setting.get());

      return access.kind === "ready" ? access.hosts[0]?.tiers.crashReports : null;
    };

    /** Every answer given so far has been taken: they pass through promises only. */
    const taken = () => new Promise((resolve) => setTimeout(resolve, 0));

    setting.follow([], "a:1");
    reads[0]?.resolve({ access: host(true), statuses: {} });
    await taken();
    setting.retry();
    setting.act({ kind: "tier", tier: "crashReports", on: false });
    writes[0]?.resolve(true);
    await taken();
    expect([reads.length, writes.length]).toEqual([3, 1]);

    // The read from before the choice answers while the one after it is still out.
    reads[1]?.resolve({ access: host(true), statuses: {} });
    await taken();
    expect(crashOn()).toBe(false);
    reads[2]?.resolve({ access: host(false), statuses: {} });
    await taken();
    expect(crashOn()).toBe(false);
  });
});

const connectionOf = (hostId: string): HostConnection => {
  const fields: Pick<HostConnection, "hostId" | "name" | "teammate"> = {
    hostId,
    name: hostId,
    teammate: null,
  };

  // SAFETY: hostRowsOf reads only the id, the name and the teammate.
  return fields as HostConnection;
};

const connected = (hostId: string, status: Partial<HostStatus> = {}) => ({
  connection: connectionOf(hostId),
  status: {
    state: "connected",
    failure: null,
    attempt: 0,
    nextAttemptAt: null,
    host: null,
    capabilities: [PRODUCT_TELEMETRY_CAPABILITY],
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
    frontAt: null,
    ...status,
  } satisfies HostStatus,
});

const sending: TelemetryStatus = {
  state: "sending",
  reason: null,
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  lockedOff: false,
  lastReportHour: null,
  queuedReports: 0,
};

describe("each Host's row (19-7)", () => {
  test("a row reads the same read as the switches: a Host it couldn't read says so", async () => {
    const statuses = await run(
      Effect.gen(function* () {
        const a = yield* fakeTelemetryHost("a", { status: sending });
        const broken = { hostId: "b", run: () => Promise.reject(new Error("dropped")) };

        const read = yield* Effect.promise(() =>
          createTelemetryConsent(memoryStorage()).read([a.host, broken])
        );

        return read.statuses;
      })
    );

    const rows = hostRowsOf(
      [connected("a"), connected("b"), connected("c", { state: "offline" })],
      statuses
    );

    expect(rows.map((row) => row.telemetry.kind)).toEqual(["status", "failed", "away"]);
    expect(rows[2]?.telemetry).toEqual({ kind: "away", state: "offline" });
  });
});

describe("opening the page releases held Reports (19-7)", () => {
  const consent = (hostId: string, held: boolean) => ({
    hostId,
    setting: { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, noticeDismissedAt: held ? null : at },
    tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  });

  test("a Host that connects held while the page is open is released (traced)", () => {
    const release = pageRelease();
    const first = release({ kind: "ready", hosts: [consent("a", false)] });
    const later = release({ kind: "ready", hosts: [consent("a", false), consent("b", true)] });

    expect([first, later]).toEqual([false, true]);
  });

  test("a Host is released once: a dismiss that didn't land isn't sent again and again", () => {
    const release = pageRelease();
    const access: SettingAccess = { kind: "ready", hosts: [consent("a", true)] };

    expect([release({ kind: "loading" }), release(access), release(access)]).toEqual([
      false,
      true,
      false,
    ]);
  });
});
