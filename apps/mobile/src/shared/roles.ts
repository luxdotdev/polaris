/**
 * A Teammate's role on what is shared with them (ADR 0112): the owner may change it after the
 * Invite, so it follows the Shares the Host answers with, as the Desktop App's `followRoles` does.
 */
import {
  type Share,
  shareCovers,
  type ShareRole,
  ShareTarget,
  type ShareTouch,
} from "@polaris/protocol";
import { type AcceptedShare, sharedHostKey } from "./store.ts";

type SharedKind = AcceptedShare["share"]["kind"];

const keyOf = (kind: SharedKind, id: string) => `${kind}:${id}`;

const targetKey = ShareTarget.match({
  Session: ({ sessionId }) => keyOf("session", sessionId),
  Constellation: ({ constellationId }) => keyOf("constellation", constellationId),
});

type LiveShare = Pick<Share, "target" | "role">;

/** Two Shares of one thing allow what either does, so the wider role wins; null for none. */
const widest = (roles: ReadonlyArray<ShareRole>): ShareRole | null =>
  roles.includes("contributor") ? "contributor" : (roles[0] ?? null);

/** The role the live Shares give on one thing. */
const liveRole = (live: ReadonlyArray<LiveShare>, key: string) =>
  widest(live.flatMap(({ target, role }) => (targetKey(target) === key ? [role] : [])));

/** `accepted` with the roles the Host at `hostKey` answered; the same array when none changed. */
export const withLiveRoles = (
  accepted: ReadonlyArray<AcceptedShare>,
  hostKey: string,
  live: ReadonlyArray<LiveShare>
): ReadonlyArray<AcceptedShare> => {
  const roleOf = (held: AcceptedShare): ShareRole =>
    sharedHostKey(held) === hostKey
      ? (liveRole(live, keyOf(held.share.kind, held.share.id)) ?? held.role)
      : held.role;

  return accepted.every((held) => roleOf(held) === held.role)
    ? accepted
    : accepted.map((held) => ({ ...held, role: roleOf(held) }));
};

/**
 * The role on the session `touch` names: the widest among the Shares covering it or its
 * Constellation, as the Host decides. `live` is what the Host last said, empty until it has; then
 * it is the Shares kept here. A thread no Share covers offers the least, a Commenter's.
 */
export const sessionRole = (
  touch: ShareTouch,
  live: ReadonlyArray<LiveShare>,
  accepted: ReadonlyArray<AcceptedShare>,
  hostKey: string
): ShareRole => {
  const kept = () =>
    accepted.flatMap(({ share, role, ...held }) => {
      const id = share.kind === "session" ? touch.sessionId : touch.constellationId;

      return share.id === id && sharedHostKey(held) === hostKey ? [role] : [];
    });

  const covering = () =>
    live.flatMap(({ target, role }) => (shareCovers(target, touch) ? [role] : []));

  return widest(live.length > 0 ? covering() : kept()) ?? "commenter";
};
