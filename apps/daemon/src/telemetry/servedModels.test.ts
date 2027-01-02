import { describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS as DEFAULTS,
  PRODUCT_TELEMETRY_SETTING_KEY,
  type ProductTelemetrySettings,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { tempDir } from "../platform/tempDir.testing.ts";
import { hostSettings } from "../settings/index.ts";
import { daemonTelemetryLayer, DaemonTelemetry } from "./send/index.ts";
import { servedModels } from "./servedModels.ts";

const HOUR = 3_600_000;

const START = Date.parse("2027-01-10T09:00:00Z");

const live = new AbortController().signal;

const setup = (answers: Array<() => Response | Promise<Response>>) => {
  const path = join(tempDir(), "models.json");
  let now = START;
  let fetches = 0;

  const open = () =>
    servedModels({
      path,
      now: () => now,
      request: async () => {
        fetches += 1;
        const answer = answers.shift();

        if (answer === undefined) throw new Error("unexpected fetch");

        return answer();
      },
    });

  return {
    path,
    open,
    fetches: () => fetches,
    wait: (ms: number) => {
      now += ms;
    },
  };
};

const list =
  (...models: ReadonlyArray<string>) =>
  () =>
    Response.json({ models });

describe("the served Model list", () => {
  test("is fetched once a day, and a restart keeps it without fetching", async () => {
    const host = setup([list("claude-opus-5-5", "gpt-9-sol"), list("gpt-9-sol", "gpt-9-luna")]);
    const first = host.open();
    await first.refresh(live);

    // This build already knows Opus 5.5.
    expect([...first.current().keys()]).toEqual(["gpt-9-sol"]);

    host.wait(23 * HOUR);
    const restarted = host.open();
    await restarted.refresh(live);
    expect([...restarted.current().keys()]).toEqual(["gpt-9-sol"]);
    expect(host.fetches()).toBe(1);

    host.wait(HOUR);
    await restarted.refresh(live);
    expect([...restarted.current().keys()]).toEqual(["gpt-9-sol", "gpt-9-luna"]);
  });

  test.each([
    ["an error", () => new Response("no", { status: 503 })],
    ["being offline", () => Promise.reject(new Error("offline"))],
    ["a list that isn't Model IDs", list("gpt-9-sol", "My private model")],
    ["a page that isn't JSON", () => new Response("<html>")],
  ])("%s keeps the list it has, and the next tick tries again", async (_name, failure) => {
    const host = setup([list("gpt-9-sol"), failure, list("gpt-9-luna")]);
    const served = host.open();
    await served.refresh(live);
    host.wait(24 * HOUR);
    await served.refresh(live);
    expect([...served.current().keys()]).toEqual(["gpt-9-sol"]);

    host.wait(HOUR);
    await served.refresh(live);
    expect([...served.current().keys()]).toEqual(["gpt-9-luna"]);
  });

  test("an answer that arrives after telemetry is turned off is dropped", async () => {
    const off = new AbortController();

    const host = setup([
      () => {
        off.abort();

        return list("gpt-9-sol")();
      },
    ]);

    const served = host.open();
    await served.refresh(off.signal);
    expect(served.current().size).toBe(0);
    expect(existsSync(host.path)).toBe(false);
  });

  test("a damaged file counts as no list", async () => {
    const host = setup([list("gpt-9-sol")]);
    writeFileSync(host.path, "{");
    const served = host.open();
    expect(served.current().size).toBe(0);
    await served.refresh(live);
    expect([...served.current().keys()]).toEqual(["gpt-9-sol"]);
  });
});

test.each<[string, ProductTelemetrySettings, number]>([
  ["the notice is pending", DEFAULTS, 0],
  [
    "only crash reports are on",
    { ...DEFAULTS, explicit: true, usageMetrics: false, noticeDismissedAt: "2027-01-10T08:00:00Z" },
    0,
  ],
  ["Usage Metrics may be sent", { ...DEFAULTS, noticeDismissedAt: "2027-01-10T08:00:00Z" }, 1],
])(
  "the hourly tick asks for the list only if Reports may go: %s",
  async (_name, consent, asked) => {
    const root = tempDir();
    const settingsPath = join(root, "host-settings.json");
    hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, consent);
    let refreshes = 0;
    const ticked = Promise.withResolvers<void>();

    const layer = daemonTelemetryLayer({
      queuePath: join(root, "reports.json"),
      settingsPath,
      env: {},
      build: { channel: "stable", isDevelopment: false },
      version: "invalid-version-for-this-empty-fixture",
      jitterMs: 0,
      request: async () => new Response(null, { status: 204 }),
      onTickComplete: ticked.resolve,
      servedModels: async () => ({
        current: () => new Map(),
        refresh: async () => {
          refreshes += 1;
        },
      }),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        yield* Effect.gen(function* () {
          yield* DaemonTelemetry;
          yield* TestClock.adjust("1 hour");

          // With only crash reports on and no diagnostics, no tick is due at all.
          if (consent.usageMetrics) yield* Effect.promise(() => ticked.promise);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(TestClock.layer())))
    );

    expect(refreshes).toBe(asked);
  }
);
