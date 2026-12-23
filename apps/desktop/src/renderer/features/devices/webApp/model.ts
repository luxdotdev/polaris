/**
 * Web App browsers in Settings → Devices and their new-browser notice (ENG-1704, ADR 0148; Paper
 * "Web App" D2, D3): the row's words, the Unlink consequence, and the announcements a toast is made
 * of, one per browser however many Hosts admitted it.
 */
import { Predicate } from "effect";
import type { LinkedDeviceView } from "../../../../shared/linkedDevicesContract.ts";
import type { WebAppAnnouncementView } from "../../../../shared/webAppAccessContract.ts";
import type { DeviceSummary, UnlinkReach } from "../model.ts";
import { day, lastSeenLine, names, noAccessLine } from "../model.ts";

export { noAccessLine };

export const WEB_APP_CAPABILITY = "web-app-access";

/** Said on a notice while this app's user access on some Hosts hasn't answered yet. */
export const checkingAccessLine = (labels: ReadonlyArray<string>) =>
  `Checking this Desktop App's user access on ${names(labels)}.`;

/** A refused Unlink, said on the notice it came from until a Client acknowledges it. */
export const unlinkFailedLine = (
  failed: ReadonlyArray<{ readonly label: string; readonly message: string }>
) =>
  `Couldn't unlink it on ${names(failed.map((f) => `${f.label} (${f.message})`))}: it is still linked there.`;

/** A refused acknowledgement: the notice stays up on every Client until one marks it seen. */
export const acknowledgeFailedLine = (labels: ReadonlyArray<string>) =>
  `Couldn't mark it seen on ${names(labels)}. Try again.`;

/** One Host's unacknowledged announcements and the login it is bound to, as the watcher last read them. */
export interface HostWebApp {
  readonly label: string;
  /** Whether its Daemon enrols desktop apps: then Unlink and acknowledging need user access. */
  readonly enrols?: boolean;
  readonly announcements: ReadonlyArray<WebAppAnnouncementView>;
}

type Admitted = Extract<WebAppAnnouncementView, { readonly _tag: "BrowserAdmitted" }>;

const admitted = (a: WebAppAnnouncementView): a is Admitted =>
  Predicate.isTagged(a, "BrowserAdmitted");

/** A browser one or more Hosts announced: what one toast says and acts on. */
export interface NewBrowser {
  readonly noiseKey: string;
  readonly name: string;
  readonly login: string;
  /** Each Host that admitted it, with the announcement to acknowledge and the device to unlink. */
  readonly on: ReadonlyArray<{
    readonly hostKey: string;
    readonly label: string;
    readonly announcementId: string;
    readonly deviceId: LinkedDeviceView["id"];
  }>;
}

/** Unacknowledged browser arrivals across Hosts, one per browser key, in arrival order. */
export const newBrowsersOf = (
  hosts: ReadonlyMap<string, HostWebApp>
): ReadonlyArray<NewBrowser> => {
  const byKey = new Map<string, NewBrowser>();

  for (const [hostKey, host] of hosts)
    for (const announcement of host.announcements.filter(admitted)) {
      const { device } = announcement;
      const seen = byKey.get(device.noiseKey);

      const entry = {
        hostKey,
        label: host.label,
        announcementId: announcement.id,
        deviceId: device.id,
      };

      byKey.set(device.noiseKey, {
        noiseKey: device.noiseKey,
        name: seen?.name ?? device.name,
        login: seen?.login ?? announcement.account.login,
        on: [...(seen?.on ?? []), entry],
      });
    }

  return [...byKey.values()];
};

/** What a toast's identity is made of: a new Host admitting it shows it again. */
export const toastKey = (browser: NewBrowser) =>
  `${browser.noiseKey}\u0000${browser.on.map((o) => o.announcementId).join("\u0000")}`;

export const newBrowserTitle = (browser: NewBrowser) => `Web App signed in: ${browser.name}`;

export const newBrowserBody = (browser: NewBrowser) =>
  `@${browser.login} can now open ${names(browser.on.map((o) => o.label))} from it. Not you? Unlink it.`;

type Passkey = Exclude<WebAppAnnouncementView, Admitted>;

/** A passkey change, said once per Account and passkey however many Hosts heard it. */
export interface PasskeyChange {
  readonly key: string;
  readonly added: boolean;
  readonly name: string;
  readonly login: string;
  readonly on: ReadonlyArray<{
    readonly hostKey: string;
    readonly label: string;
    readonly announcementId: string;
  }>;
}

export const passkeyChangesOf = (
  hosts: ReadonlyMap<string, HostWebApp>
): ReadonlyArray<PasskeyChange> => {
  const byKey = new Map<string, PasskeyChange>();

  for (const [hostKey, host] of hosts)
    for (const announcement of host.announcements.filter((a): a is Passkey => !admitted(a))) {
      const added = Predicate.isTagged(announcement, "PasskeyAdded");
      const key = `${announcement.account.issuer}\u0000${announcement.account.personId}\u0000${announcement.passkey.passkeyId}\u0000${String(added)}`;
      const seen = byKey.get(key);

      byKey.set(key, {
        key,
        added,
        name: announcement.passkey.name,
        login: announcement.account.login,
        on: [...(seen?.on ?? []), { hostKey, label: host.label, announcementId: announcement.id }],
      });
    }

  return [...byKey.values()];
};

export const passkeyTitle = (change: PasskeyChange) =>
  change.added ? `Passkey added: ${change.name}` : `Passkey removed: ${change.name}`;

export const passkeyBody = (change: PasskeyChange) =>
  change.added
    ? `@${change.login} can now sign in to the Web App with it. Not you? Turn off Web App access on your hosts.`
    : `@${change.login} can no longer sign in to the Web App with it.`;

const DAY_MS = 24 * 60 * 60 * 1000;

const signedIn = (iso: string, now: number) => {
  const at = new Date(iso);

  if (new Date(now).toDateString() !== at.toDateString()) return `Signed in ${day(iso)}`;

  return `Signed in today ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};

/** "Signed in today 09:41 · on Vega Studio · last seen now", with its expiry once unused a day. */
export const browserCaption = (
  device: DeviceSummary,
  hostLabels: ReadonlyArray<string>,
  now: number
): string => {
  const parts = [
    signedIn(device.linkedAt, now),
    `on ${names(hostLabels)}`,
    lastSeenLine(device, now),
  ];

  const idle = device.lastSeenAt === null || now - Date.parse(device.lastSeenAt) > DAY_MS;

  if (device.expiresAt !== null && idle) parts.push(`expires ${day(device.expiresAt)} if unused`);

  return parts.join(" · ");
};

/** The title's quieter half: "Web App · signed in as @rvale". */
export const browserKind = (login: string | undefined) =>
  login === undefined ? "Web App" : `Web App · signed in as @${login}`;

/** Unlink ends access on a Host; revoking stops new statements. */
export const BROWSER_REVOKE_HINT =
  "To keep it from signing in again, revoke it in Account Settings.";

/** What Unlink does to a browser: now on its Hosts, where it can't, and where to stop it signing in again. */
export const browserUnlinkConsequence = (reach: UnlinkReach): string => {
  const parts = [`Unlinking cuts this browser off from ${names(reach.reaches)} now.`];

  if (reach.excluded.length > 0)
    parts.push(
      `It stays open on ${names(reach.excluded)}: this Desktop App needs user access there to unlink it. You can also unlink it from the Mobile App.`
    );

  if (reach.unseen.length > 0) {
    const verb = reach.unseen.length === 1 ? "isn't" : "aren't";

    parts.push(
      `${names(reach.unseen)} ${verb} connected to this app: if this browser is linked there, it stays open there until you unlink it from the Desktop App or Mobile App.`
    );
  }

  return [...parts, BROWSER_REVOKE_HINT].join(" ");
};
