/**
 * Mounted once in the app (ENG-1704): watches Web App announcements on every connected Host with
 * `web-app-access`, and shows a toast that stays for each new browser and passkey change until a
 * Client acknowledges it. Open devices and Unlink acknowledge it on every Host that announced it
 * where this app holds user access; one refused there is shown again, saying what failed.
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
import {
  acknowledgeFailedLine,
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

/** What the last action on a notice failed to do, said when it is shown again. */
const failures = new Map<string, string>();

let openDevices: () => void = () => undefined;

type OnHost = { readonly hostKey: string; readonly label: string };

/** Unlink and acknowledging need user access; an unenrolling Daemon has none to hold. */
const held = ({ hostKey }: { readonly hostKey: string }) => {
  const access = userAccess.getState()[hostKey];

  return access === undefined || access.standing === "held";
};

const withAccess = <T extends OnHost>(on: ReadonlyArray<T>) => on.filter(held);

const withoutAccess = (on: ReadonlyArray<OnHost>) => on.flatMap((o) => (held(o) ? [] : [o.label]));

/** A notice's action ended: a failure shows it again, now saying what failed. */
const settle = (key: string, failure: string | null) => {
  if (failure === null) return;
  failures.set(key, failure);
  shown.delete(key);
  sync();
};

const acknowledge = async (
  on: ReadonlyArray<OnHost & { readonly announcementId: string }>
): Promise<string | null> => {
  const results = await Promise.all(
    on.map(({ hostKey, announcementId }) =>
      polaris().request("webAppAccess.acknowledge", { hostKey, id: announcementId })
    )
  );

  const refused = on.flatMap((o, i) => (results[i]?.ok === true ? [] : [o.label]));

  return refused.length === 0 ? null : acknowledgeFailedLine(refused);
};

/** Unlinks the browser on each Host that admitted it, then acknowledges what was unlinked. */
export const unlinkNewBrowser = async (browser: NewBrowser): Promise<string | null> => {
  const on = withAccess(browser.on);

  const results = await Promise.all(
    on.map((o) => polaris().request("devices.unlink", { hostKey: o.hostKey, id: o.deviceId }))
  );

  const failed = on.flatMap((o, i) => {
    const result = results[i];

    return result === undefined || result.ok ? [] : [{ ...o, message: result.error.message }];
  });

  const unlinked = on.filter((o) => !failed.some((f) => f.hostKey === o.hostKey));
  const ackFailure = await acknowledge(unlinked);

  return failed.length === 0 ? ackFailure : unlinkFailedLine(failed);
};

type Replaces = { readonly id?: string };

/** The body, then what the last action failed to do, then where this app can't act. */
const body = (key: string, said: string, on: ReadonlyArray<OnHost>) => {
  const without = withoutAccess(on);

  return [said, failures.get(key), without.length === 0 ? undefined : noAccessLine(without)]
    .filter((line) => line !== undefined)
    .join(" ");
};

const showBrowser = (browser: NewBrowser, replaces: Replaces) => {
  const actable = withAccess(browser.on);
  const key = browser.noiseKey;

  const options: ShowToastOptions = {
    ...replaces,
    source: "starlight",
    icon: createElement(PixelSparkleIcon, { size: 16 }),
    title: newBrowserTitle(browser),
    message: body(key, newBrowserBody(browser), browser.on),
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "Open devices",
      onAction: () => {
        openDevices();
        void acknowledge(actable).then((failure) => settle(key, failure));
      },
    },
  };

  // Unlink is offered only where this app holds user access to do it.
  if (actable.length === 0) return showToast(options);

  return showToast({
    ...options,
    secondaryAction: {
      label: "Unlink",
      emphasis: "secondary",
      onAction: () => void unlinkNewBrowser(browser).then((failure) => settle(key, failure)),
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
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "OK",
      emphasis: "secondary",
      onAction: () =>
        void acknowledge(withAccess(change.on)).then((failure) => settle(change.key, failure)),
    },
  });

type Wanted = { readonly said: string; readonly show: (replaces: Replaces) => string | number };

/** Every toast is shown under a string id, so a change can replace it in place. */
const idOf = (key: string) => `web-app\u0000${key}`;

/** What decides a toast's words besides its announcements: where this app may act. */
const accessOf = (on: ReadonlyArray<OnHost>) => withoutAccess(on).join("\u0000");

/** A toast for each group still announced; one acknowledged anywhere goes, one that grew is said again in place. */
function sync() {
  const hosts = webAppHosts();

  const wanted = new Map<string, Wanted>([
    ...newBrowsersOf(hosts).map(
      (b) =>
        [
          b.noiseKey,
          {
            said: `${toastKey(b)}\u0001${accessOf(b.on)}`,
            show: (r: Replaces) => showBrowser(b, r),
          },
        ] as const
    ),
    ...passkeyChangesOf(hosts).map(
      (c) =>
        [
          c.key,
          {
            said: `${JSON.stringify(c.on)}\u0001${accessOf(c.on)}`,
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
    show({ id: up?.id ?? idOf(key) });
    shown.set(key, { id: up?.id ?? idOf(key), said });
  }
}

subscribeWebApp(sync);

userAccess.subscribe(sync);

export const resetWebAppWatcher = () => {
  for (const toast of shown.values()) dismissToast(toast.id);
  shown.clear();
  failures.clear();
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
