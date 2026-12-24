/**
 * The Shares half of `packages/spec/shares.qnt` as a reference for `shares.model.slow.test.ts`:
 * `createShare`, `renewShare`, `setRole`, `revokeShare`, `tick`, `hello`, `refresh` and `call`. It
 * refines the spec's one statement per person into one per Share that lists the person's device, and adds the
 * share log; packages/spec/README.md, "Shares and Comments", has the mapping.
 */
import type { ShareLogEntry } from "@polaris/protocol";

export const MINUTE = 60_000;

const DAY = 24 * 60 * MINUTE;

/** The spec's `DEFAULT_LIFETIME`, `MAX_LIFETIME` and `STATEMENT_LIFETIME`, as CONTEXT.md states them. */
export const DEFAULT_LIFETIME = 7 * DAY;

export const MAX_LIFETIME = 30 * DAY;

const STATEMENT_LIFETIME = 15 * MINUTE;

/** Session 0 stands alone; session 1 leads the Constellation and session 2 is its Worker. */
export const WORKER = 2;

export type Target = "session0" | "session1" | "session2" | "constellation";

export type Role = "contributor" | "commenter";

/** A Grant, or `contributor` for what no Grant names. */
export type Need = "read" | "comment" | "approve" | "turn" | "start" | "contributor";

/** What the Account Server says of the person's device on an Invite. */
export type Vouch = "vouched" | "forged" | "stranger" | "unlisted";

export interface Listing {
  readonly vouch: Vouch;
  /** How long the statement it gives says it lives. */
  readonly ttl: number;
}

interface ModelShare {
  readonly person: number;
  readonly target: Target;
  role: Role;
  expires: number;
  revoked: boolean;
  expiryLogged: boolean;
  accepted: boolean;
  deviceLogged: boolean;
  /** Why the person's device was refused so far: each reason is logged once. */
  readonly refused: Set<Vouch>;
  /** When the statement the Host holds for the person's device lapses; null when not listed. */
  statement: number | null;
  readonly log: Array<ShareLogEntry["_tag"]>;
}

export interface Model {
  now: number;
  readonly shares: Map<number, ModelShare>;
  /** The issuer's side: what each Invite answers a poll. */
  readonly issuer: Map<number, Listing>;
  /** Each connected person, with the Shares that listed their device when last checked. */
  readonly connections: Map<number, ReadonlySet<number>>;
}

export const emptyModel = (now: number): Model => ({
  now,
  shares: new Map(),
  issuer: new Map(),
  connections: new Map(),
});

/** The spec's `live`. */
const live = (m: Model, share: ModelShare) => !share.revoked && share.expires > m.now;

/** The spec's `covers`. */
const covers = (target: Target, session: number) =>
  target === "constellation" ? session !== 0 : target === `session${session}`;

/** The spec's `grantOf` and `holds`. */
const holds = (role: Role, need: Need) =>
  role === "contributor" || need === "read" || need === "comment";

export const liveShares = (m: Model): ReadonlyArray<number> =>
  [...m.shares].flatMap(([id, share]) => (live(m, share) ? [id] : []));

/** The person's live Shares that list their device with a statement that stands. */
export const listing = (m: Model, person: number): ReadonlyArray<number> =>
  [...m.shares].flatMap(([id, share]) =>
    live(m, share) && share.person === person && (share.statement ?? 0) > m.now ? [id] : []
  );

/** When the person's newest statement lapses, or null with none: the spec's `statements`. */
export const vouchedUntil = (m: Model, person: number): number | null => {
  const held = listing(m, person).map((id) => m.shares.get(id)?.statement ?? 0);

  return held.length === 0 ? null : Math.max(...held);
};

/**
 * The spec's `admitted`: what outlives its Share or statement ends. The Daemon ends more than the
 * spec asks: a connection goes when any Share that listed its device does, and may come back.
 */
const settle = (m: Model) => {
  for (const share of m.shares.values()) {
    if (!share.revoked && share.expires <= m.now && !share.expiryLogged) {
      share.expiryLogged = true;
      share.log.push("Expired");
      m.connections.delete(share.person);
    }

    if (!live(m, share) || (share.statement ?? 0) <= m.now) share.statement = null;
  }

  for (const [person, held] of m.connections) {
    const now = new Set(listing(m, person));

    if (now.size === 0 || [...held].some((id) => !now.has(id))) m.connections.delete(person);
    else m.connections.set(person, now);
  }
};

/** What a poll of a live Share's Invite brings: a vouched device is kept, any other is not. */
const poll = (m: Model, id: number) => {
  const share = m.shares.get(id);
  const said = m.issuer.get(id);

  if (share === undefined || said === undefined || !live(m, share)) return;

  if (said.vouch !== "vouched") {
    share.statement = null;

    if (said.vouch !== "unlisted" && !share.refused.has(said.vouch)) {
      share.refused.add(said.vouch);
      share.log.push("DeviceRefused");
    }

    return;
  }

  // A newer statement the device presented itself outlasts the issuer's copy.
  const given = m.now + Math.min(said.ttl, STATEMENT_LIFETIME);
  share.statement = Math.max(share.statement ?? 0, given);

  if (!share.accepted) share.log.push("Accepted");
  share.accepted = true;
};

const boundedLifetime = (lifetime: number | null) =>
  lifetime === null || (lifetime > 0 && lifetime <= MAX_LIFETIME);

export const createShare = (
  m: Model,
  id: number,
  fields: {
    readonly person: number;
    readonly target: Target;
    readonly role: Role;
    readonly lifetime: number | null;
  }
): string => {
  const { person, target, role, lifetime } = fields;

  if (!boundedLifetime(lifetime)) return "expiry";

  if (target === `session${WORKER}`) return "worker";

  m.shares.set(id, {
    person,
    target,
    role,
    expires: m.now + (lifetime ?? DEFAULT_LIFETIME),
    revoked: false,
    expiryLogged: false,
    accepted: false,
    deviceLogged: false,
    refused: new Set(),
    statement: null,
    log: ["Invited"],
  });
  poll(m, id);
  settle(m);

  return "ok";
};

export const renewShare = (m: Model, id: number, lifetime: number | null): string => {
  const share = m.shares.get(id);

  if (share === undefined) return "share";

  if (share.revoked) return "ended";

  if (!boundedLifetime(lifetime)) return "expiry";
  const ended = !live(m, share);
  share.expires = m.now + (lifetime ?? DEFAULT_LIFETIME);
  share.expiryLogged = false;
  share.log.push("Renewed");

  // Its poll ended with it, so a new one asks the issuer again.
  if (ended) poll(m, id);
  settle(m);

  return "ok";
};

/** The spec's `setRole`: only connections through this Share close. */
export const setRole = (m: Model, id: number, role: Role): string => {
  const share = m.shares.get(id);

  if (share === undefined) return "share";

  if (!live(m, share)) return "ended";

  if (share.role === role) return "ok";
  share.role = role;
  share.log.push("Granted");

  if (m.connections.get(share.person)?.has(id)) m.connections.delete(share.person);

  return "ok";
};

export const revokeShare = (m: Model, id: number): string => {
  const share = m.shares.get(id);

  if (share === undefined) return "share";

  if (share.revoked) return "ok";
  share.revoked = true;
  share.log.push("Revoked");
  m.connections.delete(share.person);
  settle(m);

  return "ok";
};

export const tick = (m: Model, ms: number) => {
  m.now += ms;
  settle(m);
};

/** The issuer changes its answer for an Invite, which wakes the poll of a live Share. */
export const list = (m: Model, id: number, said: Listing) => {
  m.issuer.set(id, said);
  poll(m, id);
  settle(m);
};

/** The spec's `hello`: whether the person's device is let in. */
export const connect = (m: Model, person: number): boolean => {
  const through = listing(m, person);

  if (through.length === 0) return false;
  m.connections.set(person, new Set(through));

  for (const id of through) {
    const share = m.shares.get(id);

    if (share === undefined || share.deviceLogged) continue;
    share.deviceLogged = true;
    share.log.push("DeviceAdded");
  }

  return true;
};

/** The spec's `refresh`: a refused statement leaves the old one to lapse. */
export const refresh = (m: Model, person: number, said: Listing): string => {
  if (said.vouch === "forged") return "signature";

  if (said.vouch === "stranger") return "person";
  const until = m.now + Math.min(said.ttl, STATEMENT_LIFETIME);

  for (const id of listing(m, person)) {
    const share = m.shares.get(id);

    if (share !== undefined) share.statement = Math.max(share.statement ?? 0, until);
  }

  return "ok";
};

/** The Daemon stops and starts again `ms` later: connections end and every live Share polls anew. */
export const restart = (m: Model, ms: number) => {
  m.connections.clear();

  for (const share of m.shares.values()) share.statement = null;
  m.now += ms;
  settle(m);

  for (const id of m.shares.keys()) poll(m, id);
};

/** The spec's `decide`, over the Shares that list the person's device. */
export const decide = (m: Model, person: number, session: number, need: Need): string => {
  const covering = listing(m, person).flatMap((id) => {
    const share = m.shares.get(id);

    return share !== undefined && covers(share.target, session) ? [share] : [];
  });

  if (covering.length === 0) return "NotShared";

  if (covering.some((share) => holds(share.role, need))) return "Allowed";

  return need === "contributor" ? "NotShared" : `NotGranted ${need}`;
};
