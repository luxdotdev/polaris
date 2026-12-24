/**
 * Settings → Devices, pure (Paper D1, D1b; ENG-461): each Host's Relay route and
 * Linked Devices, folded into one row per device across Hosts (by its Noise key).
 */
import type { HostView } from "../../../shared/api.ts";
import type { LinkedDeviceView, RelayRouteView } from "../../../shared/linkedDevicesContract.ts";
import type { UserAccessView } from "../../../shared/userAccessContract.ts";
import { timeAgo } from "../settings/model/github.ts";
import { CAPABILITY as USER_ACCESS_CAPABILITY } from "../userAccess/model.ts";

export const CAPABILITY = "linked-devices";

/** `devices.watch` and each device's `connectedSince` (ENG-629). */
export const PRESENCE_CAPABILITY = "linked-devices.presence";

/** One Host as the page sees it, in the Host list's order. */
export type HostRelay = {
  readonly key: string;
  readonly label: string;
} & (
  | { readonly kind: "offline"; readonly state: string }
  | { readonly kind: "unsupported" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly route: RelayRouteView;
      readonly devices: ReadonlyArray<LinkedDeviceView>;
    }
);

type Ready = Extract<HostRelay, { kind: "ready" }>;

/** What a Host answered when asked, on the connection it was asked on. */
export interface HostAnswer {
  readonly epoch: number;
  readonly answer:
    | { readonly kind: "failed"; readonly message: string }
    | Pick<Ready, "kind" | "route" | "devices">;
}

/**
 * One Host's line, from the roster now and its own answer (04-2): the roster wins, so a Host that
 * dropped reads offline at once; an answer from an earlier connection, or none yet, is Checking….
 */
export const hostRelayOf = (host: HostView, answer: HostAnswer | undefined): HostRelay => {
  const named = { key: host.key, label: host.label };

  if (host.status.state !== "connected")
    return { ...named, kind: "offline", state: host.status.state };

  if (!host.status.capabilities.includes(CAPABILITY)) return { ...named, kind: "unsupported" };

  if (answer === undefined || answer.epoch !== host.status.epoch)
    return { ...named, kind: "loading" };

  return { ...named, ...answer.answer };
};

/** What Linked devices shows under its title: the list, or which empty line, or nothing. */
export type LinkedBody = "list" | "link-one" | "turn-relay-on" | "none";

/** An open link (starting or waiting) stands in for the empty line: it is how a device arrives. */
export const linkedBodyOf = (input: {
  readonly devices: number;
  readonly canLink: boolean;
  readonly linking: boolean;
}): LinkedBody => {
  if (input.devices > 0) return "list";

  if (input.linking) return "none";

  return input.canLink ? "link-one" : "turn-relay-on";
};

// A Host picks the names it lists: controls and marks that hide or reorder text come out. The joiner
// some emoji and scripts need stays.
const UNSEEN = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

const shownName = (name: string) =>
  name.replace(UNSEEN, "").replace(/\s+/g, " ").trim() || "Unnamed device";

/** Names that read alike: case, width, spaces and characters that draw nothing don't tell two apart. */
const alike = (name: string) =>
  name
    .normalize("NFKC")
    .replace(/[\p{Default_Ignorable_Code_Point}\s\u2800]/gu, "")
    .toLowerCase();

export interface DeviceSummary {
  readonly noiseKey: string;
  readonly relayAddress: LinkedDeviceView["relayAddress"];
  /** As its Host names it, without characters that hide or reorder text. */
  readonly name: string;
  /** Some Host names another key's device the same as some Host names this one (V-534). */
  readonly nameShared: boolean;
  /** When the first Host linked it. */
  readonly linkedAt: string;
  /** The latest session it opened with any Host; null when it hasn't yet. */
  readonly lastSeenAt: string | null;
  /** Each Host it is linked on, with that Host's id for it, its last session and its presence. */
  readonly on: ReadonlyArray<{
    readonly hostKey: string;
    readonly id: LinkedDeviceView["id"];
    readonly lastUsedAt: string | null;
    /** When its open session there began, null without one; absent from older Daemons. */
    readonly connectedSince?: string | null | undefined;
  }>;
  /** `web-app`: a browser its Account's statement admitted on each Host (ADR 0148). */
  readonly kind: "app" | "web-app";
  /** A browser's soonest expiry, unless it opens a session first; null for an app. */
  readonly expiresAt: string | null;
  /** Hosts with the relay on that don't have it: "Retry" shares it there. A browser has none. */
  readonly notShared: ReadonlyArray<{ readonly key: string; readonly label: string }>;
}

const later = (a: string | null, b: string | null) =>
  a === null ? b : b === null ? a : a > b ? a : b;

const earlier = (a: string | null, b: string | null) =>
  a === null ? b : b === null ? a : a < b ? a : b;

/** A Host with the route on and a relay URL takes linked devices. */
export const takesDevices = (host: HostRelay): host is Ready =>
  host.kind === "ready" && host.route.state === "on" && host.route.url !== null;

/** Linked devices across Hosts, oldest link first; unlinked ones are gone from Settings. */
export const devicesOf = (hosts: ReadonlyArray<HostRelay>): ReadonlyArray<DeviceSummary> => {
  const ready = hosts.filter((h): h is Ready => h.kind === "ready");
  const byKey = new Map<string, DeviceSummary>();
  // Each name any Host gives a key: one Host's name for it can't hide another's.
  const keysNamed = new Map<string, Set<string>>();

  for (const host of ready) {
    for (const device of host.devices) {
      if (device.unlinkedAt !== null) continue;

      const seen = byKey.get(device.noiseKey);
      const name = alike(shownName(device.name));

      keysNamed.set(name, (keysNamed.get(name) ?? new Set()).add(device.noiseKey));

      byKey.set(device.noiseKey, {
        noiseKey: device.noiseKey,
        relayAddress: seen?.relayAddress ?? device.relayAddress,
        name: seen?.name ?? shownName(device.name),
        nameShared: false,
        linkedAt:
          seen === undefined || device.createdAt < seen.linkedAt ? device.createdAt : seen.linkedAt,
        lastSeenAt: later(seen?.lastSeenAt ?? null, device.lastUsedAt),
        kind: device.kind ?? "app",
        expiresAt: earlier(seen?.expiresAt ?? null, device.expiresAt ?? null),
        on: [
          ...(seen?.on ?? []),
          {
            hostKey: host.key,
            id: device.id,
            lastUsedAt: device.lastUsedAt,
            connectedSince: device.connectedSince,
          },
        ],
        notShared: [],
      });
    }
  }

  const shared = new Set(
    [...keysNamed.values()].flatMap((keys) => (keys.size > 1 ? [...keys] : []))
  );

  return [...byKey.values()]
    .map((device) => ({
      ...device,
      nameShared: shared.has(device.noiseKey),
      notShared: hosts.flatMap((h) =>
        device.kind === "app" && takesDevices(h) && !device.on.some((o) => o.hostKey === h.key)
          ? [{ key: h.key, label: h.label }]
          : []
      ),
    }))
    .toSorted((a, b) => a.linkedAt.localeCompare(b.linkedAt));
};

export const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const hosts = (n: number) => `${n} host${n === 1 ? "" : "s"}`;

/** "A", "A and B", "A, B and C". */
export const names = (labels: ReadonlyArray<string>) =>
  labels.length <= 2
    ? labels.join(" and ")
    : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;

/**
 * This app's user access on a Host, which a browser's Unlink needs: `open` on a Daemon that
 * enrols no desktop apps, `unknown` until `userAccess.watch` first answers (or after it ends).
 */
export type HostAccess = "held" | "missing" | "unknown" | "open";

export const hostAccessOf = (enrols: boolean, view: UserAccessView | undefined): HostAccess => {
  if (!enrols) return "open";

  if (view === undefined) return "unknown";

  return view.standing === "held" ? "held" : "missing";
};

/** Whether a Host's Daemon enrols desktop apps, from the capabilities it announced. */
export const enrolsOf = (capabilities: ReadonlyArray<string>) =>
  capabilities.includes(USER_ACCESS_CAPABILITY);

export const actsOn = (access: HostAccess) => access === "held" || access === "open";

/** Who an Unlink pressed now reaches (V-340): it never claims a Host it can't see. */
export interface UnlinkReach {
  /** Each Host it is linked on that answered on this connection: the Hosts Unlink reaches. */
  readonly reaches: ReadonlyArray<string>;
  /** What Unlink sends, one per Host named in `reaches`, so it never reaches another. */
  readonly targets: DeviceSummary["on"];
  /** Connected Hosts still answering: Unlink waits for them. */
  readonly checking: ReadonlyArray<string>;
  /** Hosts this app can't read now (offline, or a failed answer): it may stay linked there. */
  readonly unseen: ReadonlyArray<string>;
  /** Hosts a browser is linked on where this app lacks user access: Unlink leaves it there. */
  readonly excluded: ReadonlyArray<string>;
}

/** A browser's Unlink goes only where this app holds user access; an app's goes everywhere. */
export const unlinkReachOf = (
  hosts: ReadonlyArray<HostRelay>,
  device: DeviceSummary,
  accessOf: (hostKey: string) => HostAccess = () => "open"
): UnlinkReach => {
  const labels = (keep: (h: HostRelay) => boolean) =>
    hosts.flatMap((h) => (keep(h) ? [h.label] : []));

  const access = (key: string) => (device.kind === "web-app" ? accessOf(key) : "open");
  const linked = (h: HostRelay) => device.on.some((o) => o.hostKey === h.key);

  const targets = device.on.filter(
    (o) => hosts.some((h) => h.key === o.hostKey) && actsOn(access(o.hostKey))
  );

  return {
    reaches: labels((h) => targets.some((o) => o.hostKey === h.key)),
    targets,
    checking: labels((h) => h.kind === "loading" || (linked(h) && access(h.key) === "unknown")),
    unseen: labels((h) => h.kind === "offline" || h.kind === "failed"),
    excluded: labels((h) => linked(h) && access(h.key) === "missing"),
  };
};

/** Who it reaches, waits for and can't see: the confirmation closes when this changes (V-340). */
export const reachKey = (reach: UnlinkReach): string =>
  JSON.stringify([
    reach.targets.map((o) => [o.hostKey, o.id]),
    reach.reaches,
    reach.checking,
    reach.unseen,
    reach.excluded,
  ]);

/** Said where Unlink can't go for want of user access, on the row and on its notice. */
export const noAccessLine = (labels: ReadonlyArray<string>) =>
  `This Desktop App needs user access on ${names(labels)} to unlink it or mark it seen. You can also unlink it from the Mobile App.`;

/** Why Unlink waits or can't go, or null when it can: "Checking Raspberry Pi 4…". */
export const unlinkHeld = (reach: UnlinkReach): string | null => {
  if (reach.checking.length > 0) return `Checking ${names(reach.checking)}…`;

  return reach.targets.length === 0 && reach.excluded.length > 0
    ? noAccessLine(reach.excluded)
    : null;
};

/** What Unlink does, said before it happens, naming each Host it can't reach. */
export const unlinkConsequence = (reach: UnlinkReach): string => {
  const cut = `Unlinking cuts it off from ${names(reach.reaches)} now.`;

  if (reach.unseen.length === 0) return `${cut} To use it again, link it again.`;
  const verb = reach.unseen.length === 1 ? "isn't" : "aren't";

  return `${cut} ${names(reach.unseen)} ${verb} connected to this app: if it's linked there, it stays linked until you unlink it again.`;
};

/**
 * What Retry does, said before it happens (V-342): which Hosts the key came from, since one of them
 * could have listed a key the user never linked, where it would be let in, and whether another
 * device has its name.
 */
export const shareConsequence = (device: DeviceSummary, listedBy: ReadonlyArray<string>): string =>
  [
    `${names(listedBy)} ${listedBy.length === 1 ? "lists" : "list"} this device.`,
    ...(device.nameShared
      ? [`Another linked device is also named ${device.name}, with a different key.`]
      : []),
    `Sharing links it on ${names(device.notShared.map((h) => h.label))} too, where it can do anything you can do here. Share it only if you linked it.`,
  ].join(" ");

/** The device's whole public key, in fours: a Host can pick its name, not what this key opens. */
export const keyLine = ({ noiseKey }: DeviceSummary): string =>
  `Key ${noiseKey.match(/.{1,4}/g)?.join(" ") ?? noiseKey}`;

/** What a Retry's confirmation was asked about: it closes when any of this changes. */
export const shareKey = (device: DeviceSummary): string =>
  JSON.stringify([
    device.noiseKey,
    device.relayAddress,
    device.name,
    device.nameShared,
    device.on.map((o) => o.hostKey),
    device.notShared,
  ]);

/** "Linked Oct 20 · on 3 hosts", or "… · on 2 of 3 hosts · not shared with Raspberry Pi 4". */
export const sharedLine = (device: DeviceSummary): string => {
  const linked = `Linked ${day(device.linkedAt)}`;

  if (device.notShared.length === 0) return `${linked} · on ${hosts(device.on.length)}`;

  const total = device.on.length + device.notShared.length;

  return `${linked} · on ${device.on.length} of ${hosts(total)} · not shared with ${names(device.notShared.map((h) => h.label))}`;
};

/** "last seen 4 minutes ago", "not seen yet". */
export const lastSeenLine = (device: DeviceSummary, now: number): string =>
  device.lastSeenAt === null
    ? "not seen yet"
    : `last seen ${timeAgo(now - Date.parse(device.lastSeenAt))}`;

/** A row's caption: "Linked Oct 20 · last seen 4 minutes ago", or where it isn't shared yet. */
export const deviceCaption = (device: DeviceSummary, now: number): string =>
  device.notShared.length > 0
    ? sharedLine(device)
    : `Linked ${day(device.linkedAt)} · ${lastSeenLine(device, now)}`;

/** For Daemons without presence: how recently a device must have opened a session to count. */
export const LIVE_WINDOW_MS = 5 * 60_000;

const recentlyUsed = (lastUsedAt: string | null, now: number) =>
  lastUsedAt !== null && now - Date.parse(lastUsedAt) <= LIVE_WINDOW_MS;

/**
 * Whether the device is connected to `host` now: its relay is connected and the device has a
 * session open there (ENG-629); an older Daemon's device, one opened within LIVE_WINDOW_MS.
 */
export const liveOn = (
  host: HostRelay,
  on: DeviceSummary["on"][number] | undefined,
  now: number
): boolean =>
  takesDevices(host) &&
  host.route.connected &&
  on !== undefined &&
  (on.connectedSince === undefined ? recentlyUsed(on.lastUsedAt, now) : on.connectedSince !== null);

/** "4:32 left" until `expiresAt`. */
export const timeLeft = (expiresAt: string, now: number): string => {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));

  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
};
