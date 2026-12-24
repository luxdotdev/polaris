/**
 * Handlers for `shares.*` and `account.refreshStatement`. Which connection may call which is
 * decided before they run: the Grant, device and Share gates leave Share management to the owner.
 */
import { ShareListing, ShareLogEntry, ShareRpcs, StatementRejected } from "@polaris/protocol";
import { Context, Effect, Stream } from "effect";
import type { Rpc } from "effect/rpc";
import { ClientCapabilities } from "../engine/rpc.ts";
import { actorOf } from "../extensions/connection.ts";
import { teammateOf } from "./connection.ts";
import { OWNER, personOf, ShareNotifications } from "./notifications.ts";
import { Shares } from "./service.ts";

/** A Client before ENG-952 can't decode `DeviceRefused`, and one such entry would fail its list. */
const readsRefusals = (client: Rpc.ServerClient) =>
  (Context.getOrUndefined(client.annotations, ClientCapabilities) ?? []).includes(
    "shares.device-refused"
  );

const withoutRefusals = ({ share, log }: ShareListing) =>
  new ShareListing({
    share,
    log: log.filter((entry) => !ShareLogEntry.guards.DeviceRefused(entry)),
  });

export const ShareRpcsLive = ShareRpcs.toLayer({
  "shares.create": (input, { client }) =>
    Effect.flatMap(Shares, (shares) => shares.create(input, actorOf(client))),
  "shares.renew": ({ id, expiresAt }, { client }) =>
    Effect.flatMap(Shares, (shares) => shares.renew(id, expiresAt, actorOf(client))),
  "shares.setRole": ({ id, role }, { client }) =>
    Effect.flatMap(Shares, (shares) => shares.setRole(id, role, actorOf(client))),
  "shares.revoke": ({ id }, { client }) =>
    Effect.flatMap(Shares, (shares) => shares.revoke(id, actorOf(client))),
  "shares.list": ({ target }, { client }) =>
    Effect.map(
      Effect.flatMap(Shares, (shares) => shares.list(target)),
      (listings) => (readsRefusals(client) ? listings : listings.map(withoutRefusals))
    ),
  "shares.watchPresence": ({ target }) =>
    Stream.unwrap(Effect.map(Shares, (shares) => shares.watchPresence(target))),
  // Each person mutes for themselves: a Teammate their devices, anyone else the owner's.
  "shares.mute": ({ target, muted }, { client }) => {
    const teammate = teammateOf(client);

    return Effect.flatMap(ShareNotifications, (notifications) =>
      notifications.setMuted(teammate === null ? OWNER : personOf(teammate), target, muted)
    );
  },
  // Only a Teammate's connection has a statement to renew.
  "account.refreshStatement": ({ statement }, { client }) => {
    const teammate = teammateOf(client);

    return teammate === null
      ? Effect.fail(new StatementRejected({ reason: "device" }))
      : Effect.flatMap(Shares, (shares) => shares.present(teammate, statement));
  },
});
