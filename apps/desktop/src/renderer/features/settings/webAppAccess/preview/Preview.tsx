/**
 * Web App access on fixtures (`#web-app/states`, ENG-1704): the Remote access row in each state,
 * Linked devices with browsers, and the new-browser toast. Synthetic names; nothing reaches a host.
 */
import {
  LinkedDevice,
  PersonId,
  RelayRouteStatus,
  Timestamp,
  WebAppAnnouncement,
} from "@polaris/protocol";
import {
  PixelSparkleIcon,
  SettingsCard,
  SettingsWell,
  showToast,
  Toaster,
  TooltipProvider,
} from "@polaris/ui";
import { Schema } from "effect";
import { createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { PolarisAccountView } from "../../../../../shared/accountsContract.ts";
import type { WebAppAccessView } from "../../../../../shared/webAppAccessContract.ts";
import { DeviceRow } from "../../../devices/DeviceRow.tsx";
import { devicesOf, type HostRelay, unlinkReachOf } from "../../../devices/model.ts";
import {
  newBrowserBody,
  newBrowsersOf,
  newBrowserTitle,
  noAccessLine,
  unlinkFailedLine,
} from "../../../devices/webApp/model.ts";
import { setHostWebApp, webAppHosts } from "../../../devices/webApp/store.ts";
import { bridge, mountWebAppHostPreview } from "./HostPagePreview.tsx";
import { standInBridge } from "../../../bridge.ts";
import type { Phase } from "../model.ts";
import type { RecoveryView } from "../recovery.ts";
import { WebAppAccessRow } from "../WebAppAccessRow.tsx";

const NOW = Date.parse("2026-12-16T09:45:00.000Z");

const ISSUER = "https://auth.polaris.lux.dev";

const account = (id: string, login: string, name: string, cloud: boolean): PolarisAccountView => ({
  id,
  server: cloud ? ISSUER : "https://accounts.example.dev",
  serverLabel: cloud ? "Polaris Cloud" : "accounts.example.dev",
  isPolarisCloud: cloud,
  login,
  name,
  avatar: null,
  commitEmail: `${login}@example.dev`,
  commitEmails: [],
  signedInAt: NOW,
  signedOutAt: null,
});

const RVALE = account("a1", "rvale", "Rowan Vale", true);

const WORK = account("a2", "rvale-work", "Rowan Vale", false);

const ON: WebAppAccessView = {
  state: "on",
  connected: true,
  account: { issuer: ISSUER, personId: "p1", login: "rvale", serverLabel: "Polaris Cloud" },
  accountId: RVALE.id,
  bindingGone: false,
};

const STATES: ReadonlyArray<readonly [string, Phase]> = [
  ["off, no account chosen", { kind: "off", chosen: null, failure: null }],
  ["off, account chosen", { kind: "off", chosen: RVALE, failure: null }],
  ["turning on", { kind: "turning-on", account: RVALE }],
  [
    "waiting for passkey approval",
    {
      kind: "approving",
      account: RVALE,
      approval: {
        url: `${ISSUER}/account#bindHost=${"0".repeat(64)}`,
        expiresAt: "2026-12-16T09:50:00.000Z",
        login: "rvale",
      },
    },
  ],
  [
    "approval expired",
    {
      kind: "off",
      chosen: RVALE,
      failure: {
        message:
          "The passkey approval for @rvale wasn't given within five minutes. Turn Web App access on to try again.",
        passkey: false,
      },
    },
  ],
  [
    "needs attention, binding gone",
    { kind: "on", view: { ...ON, connected: false, bindingGone: true }, userAccess: true },
  ],
  [
    "needs attention, no user access",
    { kind: "on", view: { ...ON, connected: false, bindingGone: true }, userAccess: false },
  ],
  ["on", { kind: "on", view: ON, userAccess: true }],
  ["on, connecting", { kind: "on", view: { ...ON, connected: false }, userAccess: true }],
  [
    "passkey needed",
    {
      kind: "off",
      chosen: WORK,
      failure: {
        message: "Add a passkey to @rvale-work in Account Settings first.",
        passkey: true,
      },
    },
  ],
  ["signed out", { kind: "signed-out", signingIn: false }],
  ["no user access", { kind: "no-access" }],
  ["on, no user access", { kind: "on", view: ON, userAccess: false }],
  [
    "on, bound by another desktop app",
    {
      kind: "on",
      view: {
        ...ON,
        accountId: null,
        account: {
          issuer: "https://auth.northwind.dev",
          personId: "p9",
          login: "ops",
          serverLabel: "auth.northwind.dev",
        },
      },
      userAccess: true,
    },
  ],
  ["host offline", { kind: "offline", was: ON }],
];

const noop = () => undefined;

/** The recovery form beside a working binding, in each of its states. */
const RECOVERY: ReadonlyArray<readonly [string, RecoveryView, string]> = [
  ["recovery, closed", { kind: "closed", approved: false }, ""],
  ["recovery, entering", { kind: "entering", ready: false, refusal: null }, "7F3A"],
  ["recovery, ready", { kind: "entering", ready: true, refusal: null }, "7F3A9 C21E4"],
  ["recovery, approving", { kind: "approving" }, "7F3A9 C21E4"],
  [
    "recovery, refused",
    {
      kind: "entering",
      ready: true,
      refusal:
        "Couldn't approve the recovery: Check the recovery code or start again in account settings.",
    },
    "7F3A9 C21E4",
  ],
  ["recovery, approved", { kind: "closed", approved: true }, ""],
];

const recoveryOf = (name: string) => {
  const found = RECOVERY.find(([state]) => state === name);

  return found === undefined
    ? { view: { kind: "closed" as const, approved: false }, typed: "" }
    : { view: found[1], typed: found[2] };
};

const State = ({ name, phase }: { readonly name: string; readonly phase: Phase }) => (
  <div className="flex flex-col gap-2" data-testid={`web-app-state-${name}`}>
    <span className="text-caption text-text-subtle font-mono uppercase">{name}</span>
    <SettingsCard title="Remote access" aside="Each route off until you turn it on">
      <SettingsWell>
        <WebAppAccessRow
          hostLabel="Vega Studio"
          phase={phase}
          accounts={[RVALE, WORK]}
          needsPasskey={phase.kind === "off" && phase.failure?.passkey === true ? [WORK.id] : []}
          busy={phase.kind === "turning-on"}
          onSwitch={noop}
          onChoose={noop}
          onAddAccount={noop}
          onAccountSettings={noop}
          onRetry={noop}
          onOpenApproval={noop}
          onCancelApproval={noop}
          recovery={{
            ...recoveryOf(name),
            onOpen: noop,
            onType: noop,
            onCancel: noop,
            onApprove: noop,
          }}
        />
      </SettingsWell>
    </SettingsCard>
  </div>
);

const device = Schema.decodeUnknownSync(LinkedDevice);

const SAFARI = (id: string) =>
  device({
    id,
    name: "Safari, macOS",
    relayAddress: "S".repeat(22),
    noiseKey: "s".repeat(43),
    createdAt: "2026-12-16T09:41:00.000Z",
    lastUsedAt: "2026-12-16T09:44:30.000Z",
    unlinkedAt: null,
    kind: "web-app",
    expiresAt: "2026-12-30T09:44:30.000Z",
  });

const FIREFOX = device({
  id: "d-firefox",
  name: "Firefox, Windows",
  relayAddress: "F".repeat(22),
  noiseKey: "f".repeat(43),
  createdAt: "2026-12-02T18:10:00.000Z",
  lastUsedAt: "2026-12-04T21:02:00.000Z",
  unlinkedAt: null,
  kind: "web-app",
  expiresAt: "2026-12-18T21:02:00.000Z",
});

const IPHONE = (id: string) =>
  device({
    id,
    name: "Rowan's iPhone",
    relayAddress: "I".repeat(22),
    noiseKey: "i".repeat(43),
    createdAt: "2026-11-20T08:00:00.000Z",
    lastUsedAt: "2026-12-16T09:30:00.000Z",
    unlinkedAt: null,
  });

/** A second key build-box alone lists under the phone's name: Retry marks it and shows the key (V-534). */
const NAMESAKE = device({
  id: "d5",
  name: "Rowan's iPhone",
  relayAddress: "N".repeat(22),
  noiseKey: "q7Zk2VbX9sLm4TfRw1Hc8YpNe3Jd6GuAo5Ki0BxQvEs",
  createdAt: "2026-12-15T22:14:00.000Z",
  lastUsedAt: null,
  unlinkedAt: null,
});

const ROUTE = Schema.decodeUnknownSync(RelayRouteStatus)({
  state: "on",
  url: "wss://relay.polaris.lux.dev/v1",
  connected: true,
  hostAddress: "A".repeat(22),
  hostNoiseKey: "a".repeat(43),
});

const HOSTS: ReadonlyArray<HostRelay> = [
  {
    key: "studio",
    label: "Vega Studio",
    kind: "ready",
    route: ROUTE,
    devices: [IPHONE("d1"), SAFARI("d2"), FIREFOX],
  },
  {
    key: "build",
    label: "build-box",
    kind: "ready",
    route: ROUTE,
    devices: [IPHONE("d3"), SAFARI("d4"), NAMESAKE],
  },
];

const seed = () => {
  for (const [key, label, id] of [
    ["studio", "Vega Studio", "d2"],
    ["build", "build-box", "d4"],
  ] as const)
    setHostWebApp(key, {
      label,
      announcements: [
        WebAppAnnouncement.cases.BrowserAdmitted.make({
          id: `ann-${key}`,
          account: {
            issuer: ISSUER,
            personId: PersonId.make("p1"),
            login: "rvale",
            name: "Rowan Vale",
          },
          at: Timestamp.make("2026-12-16T09:41:00.000Z"),
          device: SAFARI(id),
        }),
      ],
    });
};

const labelOf = (key: string) => HOSTS.find((h) => h.key === key)?.label ?? key;

const Devices = () => (
  <div data-testid="web-app-devices">
    <SettingsCard title="Linked devices">
      <SettingsWell>
        {devicesOf(HOSTS).map((d) => (
          <DeviceRow
            key={d.noiseKey}
            device={d}
            hostLabels={d.on.map((o) => labelOf(o.hostKey))}
            now={NOW}
            busy={null}
            reach={unlinkReachOf(HOSTS, d, (key) => (key === "build" ? "missing" : "held"))}
            onUnlink={noop}
            onRetry={noop}
          />
        ))}
      </SettingsWell>
      <p className="pl-gap text-caption text-text-subtle flex min-h-10 items-center">
        Each one can do anything you can do here, except link devices. Browsers reach only hosts
        with Web App access on.
      </p>
    </SettingsCard>
  </div>
);

const Toast = () => {
  useEffect(() => {
    const [browser] = newBrowsersOf(webAppHosts());

    if (browser === undefined) return;

    showToast({
      source: "starlight",
      icon: createElement(PixelSparkleIcon, { size: 16 }),
      title: newBrowserTitle(browser),
      // As the watcher says it after build-box refused an Unlink, with Vega Studio still announcing.
      message: [
        unlinkFailedLine([{ label: "build-box", message: "relay away" }]),
        noAccessLine(["Raspberry Pi 4"]),
        newBrowserBody(browser),
      ].join(" "),
      wrapMessage: true,
      keepOnAction: true,
      duration: Number.POSITIVE_INFINITY,
      action: { label: "Open devices", onAction: noop },
      secondaryAction: { label: "Unlink", emphasis: "secondary", onAction: noop },
    });
  }, []);

  return <Toaster />;
};

export const mountWebAppPreview = (root: HTMLElement) => {
  if (location.hash.startsWith("#web-app/host")) {
    mountWebAppHostPreview(root);

    return () => undefined;
  }

  standInBridge(bridge);
  seed();
  createRoot(root).render(
    <TooltipProvider>
      <div className="bg-bg min-h-screen p-8" data-testid="web-app-preview">
        <div className="mx-auto flex w-[860px] flex-col gap-6">
          {STATES.map(([name, phase]) => (
            <State key={name} name={name} phase={phase} />
          ))}
          {RECOVERY.slice(1).map(([name]) => (
            <State key={name} name={name} phase={{ kind: "on", view: ON, userAccess: true }} />
          ))}
          <Devices />
        </div>
      </div>
      <Toast />
    </TooltipProvider>
  );

  return () => undefined;
};
