/**
 * Mounted once in the app (ENG-1704): watches Web App announcements on every connected Host with
 * `web-app-access`, and shows a toast that stays for each new browser and passkey change until a
 * Client acknowledges it. Its actions leave it up: only the feed clearing takes it down, so a
 * refusal on one Host is said in place, first, and Open devices without user access acks nothing.
 */
import {
  dismissToast,
  PixelKeyIcon,
  PixelSparkleIcon,
  type ShowToastOptions,
  showToast,
} from "@polaris/ui";
import { createElement, useEffect } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { userAccess } from "../../userAccess/store.ts";
import { actsOn, enrolsOf, type HostAccess, hostAccessOf } from "../model.ts";
import {
  acknowledgeFailedLine,
  checkingAccessLine,
  type NewBrowser,
  newBrowserBody,
  newBrowsersOf,
  newBrowserTitle,
  noAccessLine,
  type PasskeyChange,
  passkeyBody,
  passkeyChangesOf,
  passkeyTitle,
  toastKey,
  unlinkFailedLine,
  WEB_APP_CAPABILITY,
} from "./model.ts";
import { resetWebAppHosts, setHostWebApp, subscribeWebApp, webAppHosts } from "./store.ts";

/** The toast up for each browser or passkey change, and what it said: a feed's repeats don't show it twice. */
const shown = new Map<string, { readonly id: string; readonly said: string }>();

/** What the last action on a notice failed to do, said first until one succeeds or it goes. */
const failures = new Map<string, string>();

/** Notices with an action out: a second press waits for the first. */
const pending = new Set<string>();

/** Each new toast takes a fresh id, so it never lands on one sonner is still taking down. */
let generation = 0;

let openDevices: () => void = () => undefined;

type OnHost = { readonly hostKey: string; readonly label: string };

const accessOn = ({ hostKey }: OnHost): HostAccess => {
  const host = webAppHosts().get(hostKey);

  return host === undefined
    ? "unknown"
    : hostAccessOf(host.enrols ?? false, userAccess.getState()[hostKey]);
};

/** Unlink and acknowledging go only where this app holds user access, or its Daemon enrols none. */
const withAccess = <T extends OnHost>(on: ReadonlyArray<T>) =>
  on.filter((o) => actsOn(accessOn(o)));

const labelsWith = (on: ReadonlyArray<OnHost>, access: HostAccess) =>
  on.flatMap((o) => (accessOn(o) === access ? [o.label] : []));

/** A notice's action ended: a failure is said in place; a success waits for the feed to clear it. */
const settle = (key: string, failure: string | null) => {
  pending.delete(key);

  if (failure === null) failures.delete(key);
  else failures.set(key, failure);
  sync();
};

/** Runs `action` for the notice `key` unless one is already out for it. */
const once = (key: string, action: () => Promise<string | null>) => {
  if (pending.has(key)) return;
  pending.add(key);
  void action().then((failure) => settle(key, failure));
};

const acknowledge = async (
  on: ReadonlyArray<OnHost & { readonly announcementId: string }>
): Promise<string | null> => {
  const results = await Promise.all(
    on.map(async (o) => {
      if (!actsOn(accessOn(o))) return [];

      const result = await polaris().request("webAppAccess.acknowledge", {
        hostKey: o.hostKey,
        id: o.announcementId,
      });

      return result.ok ? [] : [o.label];
    })
  );

  const refused = results.flat();

  return refused.length === 0 ? null : acknowledgeFailedLine(refused);
};

/** The Daemon removes the notice in the Unlink transaction; no second request is needed. */
export const unlinkNewBrowser = async (browser: NewBrowser): Promise<string | null> => {
  const results = await Promise.all(
    browser.on.map(async (o) => {
      if (!actsOn(accessOn(o))) return [];

      const result = await polaris().request("devices.unlink", {
        hostKey: o.hostKey,
        id: o.deviceId,
      });

      return result.ok ? [] : [{ ...o, message: result.error.message }];
    })
  );

  const failed = results.flat();

  return failed.length === 0 ? null : unlinkFailedLine(failed);
};

type Replaces = { readonly id?: string };

/** What the last action failed to do and where this app can't act, then the body: the clamp can't cut a reason. */
const body = (key: string, said: string, on: ReadonlyArray<OnHost>) => {
  const missing = labelsWith(on, "missing");
  const unknown = labelsWith(on, "unknown");

  return [
    failures.get(key),
    missing.length === 0 ? undefined : noAccessLine(missing),
    unknown.length === 0 ? undefined : checkingAccessLine(unknown),
    said,
  ]
    .filter((line) => line !== undefined)
    .join(" ");
};

const showBrowser = (browser: NewBrowser, replaces: Replaces) => {
  const key = browser.noiseKey;

  const options: ShowToastOptions = {
    ...replaces,
    source: "starlight",
    icon: createElement(PixelSparkleIcon, { size: 16 }),
    title: newBrowserTitle(browser),
    message: body(key, newBrowserBody(browser), browser.on),
    wrapMessage: true,
    keepOnAction: true,
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "Open devices",
      onAction: () => {
        openDevices();
        const actable = withAccess(browser.on);

        // Without user access anywhere it marks nothing seen: the notice stays for a Client that can.
        if (actable.length > 0) once(key, () => acknowledge(actable));
      },
    },
  };

  // Unlink is offered only where this app holds user access to do it.
  if (withAccess(browser.on).length === 0) return showToast(options);

  return showToast({
    ...options,
    secondaryAction: {
      label: "Unlink",
      emphasis: "secondary",
      onAction: () => once(key, () => unlinkNewBrowser(browser)),
    },
  });
};

const showPasskey = (change: PasskeyChange, replaces: Replaces) =>
  showToast({
    ...replaces,
    source: "starlight",
    icon: createElement(PixelKeyIcon, { size: 16 }),
    title: passkeyTitle(change),
    message: body(change.key, passkeyBody(change), change.on),
    wrapMessage: true,
    keepOnAction: true,
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "OK",
      emphasis: "secondary",
      onAction: () => {
        const actable = withAccess(change.on);

        if (actable.length > 0) once(change.key, () => acknowledge(actable));
      },
    },
  });

type Wanted = { readonly said: string; readonly show: (replaces: Replaces) => string | number };

/** What decides a toast's words besides its announcements: its failure and where this app may act. */
const stateOf = (key: string, on: ReadonlyArray<OnHost>) =>
  [failures.get(key) ?? "", ...on.map(accessOn)].join("\u0000");

/** A toast for each group still announced; one acknowledged anywhere goes, one that changed is said again in place. */
function sync() {
  const hosts = webAppHosts();

  const wanted = new Map<string, Wanted>([
    ...newBrowsersOf(hosts).map(
      (b) =>
        [
          b.noiseKey,
          {
            said: `${toastKey(b)}\u0001${stateOf(b.noiseKey, b.on)}`,
            show: (r: Replaces) => showBrowser(b, r),
          },
        ] as const
    ),
    ...passkeyChangesOf(hosts).map(
      (c) =>
        [
          c.key,
          {
            said: `${JSON.stringify(c.on)}\u0001${stateOf(c.key, c.on)}`,
            show: (r: Replaces) => showPasskey(c, r),
          },
        ] as const
    ),
  ]);

  for (const [key, toast] of shown)
    if (!wanted.has(key)) {
      dismissToast(toast.id);
      shown.delete(key);
    }

  for (const key of failures.keys()) if (!wanted.has(key)) failures.delete(key);

  for (const [key, { said, show }] of wanted) {
    const up = shown.get(key);

    if (up?.said === said) continue;
    const id = up?.id ?? `web-app\u0000${key}\u0000${++generation}`;

    show({ id });
    shown.set(key, { id, said });
  }
}

subscribeWebApp(sync);

userAccess.subscribe(sync);

export const resetWebAppWatcher = () => {
  for (const toast of shown.values()) dismissToast(toast.id);
  shown.clear();
  failures.clear();
  pending.clear();
  resetWebAppHosts();
};

/** One Host's feed, for one connection under one name: a reconnect or a rename reads afresh. */
const HostWatch = ({
  hostKey,
  label,
  epoch,
  enrols,
}: {
  readonly hostKey: string;
  readonly label: string;
  readonly epoch: number;
  readonly enrols: boolean;
}) => {
  useEffect(() => {
    const stop = polaris().subscribe(
      "webAppAccess.announcements",
      { hostKey },
      {
        items: (items) => {
          const last = items.at(-1);

          if (last !== undefined) setHostWebApp(hostKey, { label, enrols, announcements: last });
        },
        end: () => setHostWebApp(hostKey, null),
      }
    );

    return () => {
      stop();
      setHostWebApp(hostKey, null);
    };
  }, [hostKey, label, epoch, enrols]);

  return null;
};

const watched = (host: HostView) =>
  host.status.state === "connected" && host.status.capabilities.includes(WEB_APP_CAPABILITY);

export const WebAppWatcher = () => {
  const hosts = useApp((s) => s.hosts);
  const { openSettings } = useShellActions();

  useEffect(() => {
    openDevices = () => openSettings("devices");
  }, [openSettings]);

  return hosts
    .filter(watched)
    .map((h) => (
      <HostWatch
        key={h.key}
        hostKey={h.key}
        label={h.label}
        epoch={h.status.epoch}
        enrols={h.status.state === "connected" && enrolsOf(h.status.capabilities)}
      />
    ));
};
