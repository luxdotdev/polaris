/**
 * The recovery and binding pages in every state, on fixtures with synthetic names, for the
 * preview's `/screens/<name>` and their screenshots (ENG-1713). Nothing here reaches a server.
 */
import { Option, Schema } from "effect";
import { bindDetails, FAKE_OPTIONS, fullAccount, RECOVERY_CODE } from "./fake.testing.ts";
import { Bind, Recovery } from "./flows.ts";
import type { Screen } from "./render.ts";
import { Page } from "./route.ts";
import { initial, Load } from "./state.ts";
import { Ceremony } from "./view/solo.ts";
import { CreationOptionsJSON } from "./webauthnJson.ts";

const NOW = new Date("2026-12-16T09:41:00.000Z");

const started = {
  code: RECOVERY_CODE,
  expiresAt: "2026-12-16T09:51:00.000Z",
  options: Option.getOrThrow(
    Schema.decodeUnknownOption(CreationOptionsJSON)({ ...FAKE_OPTIONS, challenge: "c" })
  ),
};

const details = bindDetails(NOW);

const RECOVER: ReadonlyArray<readonly [string, Recovery]> = [
  ["offer", Recovery.Offer()],
  ["starting", Recovery.Starting()],
  ["waiting", Recovery.Waiting({ started })],
  ["approved", Recovery.Approved({ started, reason: null })],
  [
    "approved-dismissed",
    Recovery.Approved({
      started,
      reason: "The passkey step was cancelled or timed out. Try again when you're ready.",
    }),
  ],
  ["adding", Recovery.Adding({ started })],
  ["expired", Recovery.Expired()],
  ["used", Recovery.Used({ reason: null })],
  ["unavailable", Recovery.Unavailable()],
  ["limited", Recovery.Limited()],
  ["recovered", Recovery.Recovered()],
];

const BIND: ReadonlyArray<readonly [string, Bind]> = [
  ["loading", Bind.Loading()],
  ["asking", Bind.Asking({ details, reason: null })],
  ["approving", Bind.Approving({ details })],
  [
    "dismissed",
    Bind.Asking({
      details,
      reason: "The passkey step was cancelled or timed out. Try again when you're ready.",
    }),
  ],
  ["approved", Bind.Approved({ details })],
  ["declined", Bind.Declined({ details })],
  ["gone", Bind.Gone()],
  ["no-passkey", Bind.NoPasskey()],
  ["failed", Bind.Failed({ reason: "This server didn't answer. Try again." })],
  ["signed-out", Bind.SignedOut()],
];

const ready = { ...initial, load: Load.Ready({ account: fullAccount(NOW) }) };

const base = {
  server: "Polaris Cloud",
  clock: { now: NOW, timeZone: "UTC" },
  state: ready,
  ceremony: Ceremony.Idle(),
  recovery: Recovery.Offer(),
  bind: Bind.Loading(),
};

const screen = (overrides: Partial<Screen> & Pick<Screen, "page">): Screen => ({
  ...base,
  ...overrides,
});

/** Every screen by name: `recover-<state>`, `bind-<state>`, and the ways into recovery. */
export const SCREENS: ReadonlyMap<string, Screen> = new Map<string, Screen>([
  ...RECOVER.map(([name, recovery]): [string, Screen] => [
    `recover-${name}`,
    screen({ page: Page.Recover(), recovery }),
  ]),
  ...BIND.map(([name, bind]): [string, Screen] => [
    `bind-${name}`,
    screen({ page: Page.BindHost({ bindHost: "b0".repeat(32) }), bind }),
  ]),
  [
    "locked",
    screen({
      page: Page.AddPasskey({ resume: null, another: false }),
      ceremony: Ceremony.Locked(),
    }),
  ],
  ["passkeys-lost-link", screen({ page: Page.Settings({ page: "passkeys" }) })],
]);
