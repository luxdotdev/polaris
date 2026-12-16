/**
 * Mounted once in the app (ENG-1704): watches Web App announcements on every connected Host with
 * `web-app-access`, and shows a toast that stays for each new browser and passkey change until a
 * Client acknowledges it. Open devices and Unlink acknowledge it on every Host that announced it.
 */
import { dismissToast, PixelKeyIcon, PixelSparkleIcon, showToast } from "@polaris/ui";
import { createElement, useEffect } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import { showFailure } from "../../session/dispatch.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import {
  type NewBrowser,
  newBrowserBody,
  newBrowsersOf,
  newBrowserTitle,
  type PasskeyChange,
  passkeyBody,
  passkeyChangesOf,
  passkeyTitle,
  toastKey,
  WEB_APP_CAPABILITY,
} from "./model.ts";
import { resetWebAppHosts, setHostWebApp, subscribeWebApp, webAppHosts } from "./store.ts";

/** The toast up for each browser or passkey change, and what it said: a feed's repeats don't show it twice. */
const shown = new Map<string, { readonly id: string; readonly said: string }>();

let openDevices: () => void = () => undefined;

const acknowledge = (
  on: ReadonlyArray<{ readonly hostKey: string; readonly announcementId: string }>
) =>
  Promise.all(
    on.map(({ hostKey, announcementId }) =>
      polaris().request("webAppAccess.acknowledge", { hostKey, id: announcementId })
    )
  );

/** Unlinks the browser on each Host that admitted it, then acknowledges what was unlinked. */
export const unlinkNewBrowser = async (browser: NewBrowser) => {
  const results = await Promise.all(
    browser.on.map((o) =>
      polaris().request("devices.unlink", { hostKey: o.hostKey, id: o.deviceId })
    )
  );

  const failed = browser.on.filter((_, i) => results[i]?.ok !== true);

  if (failed.length > 0)
    showFailure(
      `Couldn't unlink ${browser.name}`,
      `It is still linked on ${failed.map((o) => o.label).join(", ")}. Unlink it in Devices.`
    );

  await acknowledge(browser.on.filter((o) => !failed.includes(o)));
};

type Replaces = { readonly id?: string };

const showBrowser = (browser: NewBrowser, replaces: Replaces) =>
  showToast({
    ...replaces,
    source: "starlight",
    icon: createElement(PixelSparkleIcon, { size: 16 }),
    title: newBrowserTitle(browser),
    message: newBrowserBody(browser),
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "Open devices",
      onAction: () => {
        openDevices();
        void acknowledge(browser.on);
      },
    },
    secondaryAction: {
      label: "Unlink",
      emphasis: "secondary",
      onAction: () => void unlinkNewBrowser(browser),
    },
  });

const showPasskey = (change: PasskeyChange, replaces: Replaces) =>
  showToast({
    ...replaces,
    source: "starlight",
    icon: createElement(PixelKeyIcon, { size: 16 }),
    title: passkeyTitle(change),
    message: passkeyBody(change),
    duration: Number.POSITIVE_INFINITY,
    action: { label: "OK", emphasis: "secondary", onAction: () => void acknowledge(change.on) },
  });

type Wanted = { readonly said: string; readonly show: (replaces: Replaces) => string | number };

/** Every toast is shown under a string id, so a change can replace it in place. */
const idOf = (key: string) => `web-app\u0000${key}`;

/** A toast for each group still announced; one acknowledged anywhere goes, one that grew is said again in place. */
const sync = () => {
  const hosts = webAppHosts();

  const wanted = new Map<string, Wanted>([
    ...newBrowsersOf(hosts).map(
      (b) => [b.noiseKey, { said: toastKey(b), show: (r: Replaces) => showBrowser(b, r) }] as const
    ),
    ...passkeyChangesOf(hosts).map(
      (c) =>
        [c.key, { said: JSON.stringify(c.on), show: (r: Replaces) => showPasskey(c, r) }] as const
    ),
  ]);

  for (const [key, toast] of shown)
    if (!wanted.has(key)) {
      dismissToast(toast.id);
      shown.delete(key);
    }

  for (const [key, { said, show }] of wanted) {
    const up = shown.get(key);

    if (up?.said === said) continue;
    show({ id: up?.id ?? idOf(key) });
    shown.set(key, { id: up?.id ?? idOf(key), said });
  }
};

subscribeWebApp(sync);

export const resetWebAppWatcher = () => {
  for (const toast of shown.values()) dismissToast(toast.id);
  shown.clear();
  resetWebAppHosts();
};

/** One Host's feed, for one connection under one name: a reconnect or a rename reads afresh. */
const HostWatch = ({
  hostKey,
  label,
  epoch,
}: {
  readonly hostKey: string;
  readonly label: string;
  readonly epoch: number;
}) => {
  useEffect(() => {
    const stop = polaris().subscribe(
      "webAppAccess.announcements",
      { hostKey },
      {
        items: (items) => {
          const last = items.at(-1);

          if (last !== undefined) setHostWebApp(hostKey, { label, announcements: last });
        },
        end: () => setHostWebApp(hostKey, null),
      }
    );

    return () => {
      stop();
      setHostWebApp(hostKey, null);
    };
  }, [hostKey, label, epoch]);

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
    .map((h) => <HostWatch key={h.key} hostKey={h.key} label={h.label} epoch={h.status.epoch} />);
};
