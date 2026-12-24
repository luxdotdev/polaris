/**
 * A Teammate's role on what is shared with them (ADR 0112): the owner may change it after the
 * Invite, so it follows the Shares the Host answers with, as the Desktop App's `followRoles` does.
 */
import { type Share, type ShareRole, ShareTarget } from "@polaris/protocol";
import { type AcceptedShare, sharedHostKey } from "./store.ts";

type SharedKind = AcceptedShare["share"]["kind"];

const keyOf = (kind: SharedKind, id: string) => `${kind}:${id}`;

const targetKey = ShareTarget.match({
  Session: ({ sessionId }) => keyOf("session", sessionId),
  Constellation: ({ constellationId }) => keyOf("constellation", constellationId),
});

/** The role the live Shares give on one thing; two allow what either does, so the wider wins. */
const liveRole = (live: ReadonlyArray<Pick<Share, "target" | "role">>, key: string) => {
  const roles = live.flatMap(({ target, role }) => (targetKey(target) === key ? [role] : []));

  return roles.includes("contributor") ? "contributor" : (roles[0] ?? null);
};

/** `accepted` with the roles the Host at `hostKey` answered; the same array when none changed. */
export const withLiveRoles = (
  accepted: ReadonlyArray<AcceptedShare>,
  hostKey: string,
  live: ReadonlyArray<Pick<Share, "target" | "role">>
): ReadonlyArray<AcceptedShare> => {
  const roleOf = (held: AcceptedShare): ShareRole =>
    sharedHostKey(held) === hostKey
      ? (liveRole(live, keyOf(held.share.kind, held.share.id)) ?? held.role)
      : held.role;

  return accepted.every((held) => roleOf(held) === held.role)
    ? accepted
    : accepted.map((held) => ({ ...held, role: roleOf(held) }));
};

/** The role on one session: its live Shares', else, with the Host away, the one kept here. */
export const sessionRole = (
  sessionId: string,
  live: ReadonlyArray<Pick<Share, "target" | "role">>,
  accepted: ReadonlyArray<AcceptedShare>,
  hostKey: string
): ShareRole | null => {
  const kept = accepted.find(
    ({ share, ...held }) =>
      share.kind === "session" && share.id === sessionId && sharedHostKey(held) === hostKey
  );

  return liveRole(live, keyOf("session", sessionId)) ?? kept?.role ?? null;
};
