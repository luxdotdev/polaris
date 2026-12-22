import { expect, mock, test } from "bun:test";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import { Effect } from "effect";
import { createElement } from "react";
import type { TelemetryAction } from "./actions.ts";
import { createTelemetryConsent } from "./consent.ts";
import { fakeTelemetryHost, memoryStorage } from "./daemon.testing.ts";
import { expand, mockNative, press, texts } from "./render.testing.ts";
import type { SettingHost } from "./source.ts";

mockNative();

const realFollowedHosts = await import("../../home/feed/useFollowedHosts.ts");

void mock.module("../../home/feed/useFollowedHosts.ts", () => ({
  ...realFollowedHosts,
  useFollowedHosts: () => [],
}));

void mock.module("./useProductTelemetry.ts", () => ({
  useTelemetrySetting: () => null,
  useHostTelemetry: () => null,
}));

const { TelemetryNoticeView } = await import("./TelemetryNotice.tsx");

const { NOTICE_COPY } = await import("./model.ts");

test("Turn off on one transcript's notice reaches every Host, one of them after it reconnects", async () => {
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const thread = yield* fakeTelemetryHost("thread");
        const other = yield* fakeTelemetryHost("other");
        const reconnecting = yield* fakeTelemetryHost("reconnecting");
        const consent = createTelemetryConsent(memoryStorage());
        let connected: ReadonlyArray<SettingHost> = [thread.host, other.host];
        let acted: Promise<boolean> = Promise.resolve(true);

        const { access } = yield* Effect.promise(() => consent.read(connected));

        const setting = {
          access,
          saving: false,
          saveFailed: false,
          act: (action: TelemetryAction) => {
            acted = consent.act(connected, action);
          },
          retry: () => undefined,
        };

        const tree = expand(
          createElement(TelemetryNoticeView, { setting, hostId: "thread", onWhatsSent: () => {} })
        );

        const shown = texts(tree);
        press(tree, NOTICE_COPY.turnOff);
        yield* Effect.promise(() => acted);
        connected = [...connected, reconnecting.host];
        const { access: after } = yield* Effect.promise(() => consent.read(connected));

        const rerendered = expand(
          createElement(TelemetryNoticeView, {
            setting: { ...setting, access: after },
            hostId: "thread",
            onWhatsSent: () => {},
          })
        );

        return {
          shown,
          stored: [thread.stored(), other.stored(), reconnecting.stored()],
          gone: rerendered === null,
        };
      })
    )
  );

  expect(result.shown).toContain(NOTICE_COPY.title);
  const off = { usageMetrics: false, crashReports: false, cpuProfiles: false, explicit: true };
  expect(result.stored).toMatchObject([off, off, off]);
  // The reconnecting Host's notice stays its own: with every tier off, nothing is released.
  expect(result.stored[2]?.noticeDismissedAt).toBe(
    DEFAULT_PRODUCT_TELEMETRY_SETTINGS.noticeDismissedAt
  );
  expect(result.gone).toBe(true);
});
