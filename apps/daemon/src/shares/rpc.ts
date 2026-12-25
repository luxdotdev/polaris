/**
 * Handlers for `shares.*` and `account.refreshStatement`. Which connection may call which is
 * decided before they run: the Grant, device and Share gates leave Share management to the owner.
 */
import {
  ShareListing,
  ShareLogEntry,
  ShareRpcs,
  type ShareTarget,
  StatementRejected,
} from "@polaris/protocol";
import { Context, Effect, Match, Option, Stream } from "effect";
import type { Rpc } from "effect/rpc";
import type { PairingVisibility } from "../constellation/sweeps/visibility.ts";
import { ClientCapabilities } from "../engine/rpc.ts";
import { actorOf } from "../extensions/connection.ts";
import { EventStore } from "../store/EventStore.ts";
import { actorOf as callerOf } from "../transport/actor.ts";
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

/** A session `visibility` hides, or any Constellation while the reader is confined. */
const hides = (visibility: PairingVisibility, target: ShareTarget) =>
  Match.valueTags(target, {
    Session: ({ sessionId }) => visibility.hidesSession(sessionId),
    Constellation: () => visibility.sides.length > 0,
  });

/** Who views `target`; an agent it is hidden from reads nobody, once, and no changes (V-431). */
const watchPresence = Effect.fnUntraced(function* (
  target: ShareTarget,
  client: Rpc.ServerClient,
  models: EventStore["Service"]["model"] | null
) {
  const presence = (yield* Shares).watchPresence(target);
  const reader = callerOf(client);

  if (reader.kind === "user") return presence;

  // Without the read model an agent is told of nobody.
  if (models === null) return Stream.succeed([]);

  const { feedVisibility } = yield* Effect.promise(
    () => import("../constellation/sweeps/feeds.ts")
  );

  const visibilityOf = feedVisibility(reader);

  return presence.pipe(
    Stream.mapEffect((viewers) =>
      Effect.map(models, (model) => (hides(visibilityOf(model), target) ? null : viewers))
    ),
    Stream.changesWith((before, after) => before === null && after === null),
    Stream.map((viewers) => viewers ?? [])
  );
});

export const ShareRpcsLive = ShareRpcs.toLayer(
  Effect.gen(function* () {
    const models = Option.getOrNull(
      Option.map(yield* Effect.serviceOption(EventStore), (store) => store.model)
    );

    return {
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
      "shares.watchPresence": ({ target }, { client }) =>
        Stream.unwrap(watchPresence(target, client, models)),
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
    };
  })
);
