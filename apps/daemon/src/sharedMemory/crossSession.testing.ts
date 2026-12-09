import { PersonId, Share, ShareId, SharePerson, type ShareTarget } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../store/EventStore.ts";

/** Inert Share records published in the same order as the real Share service. */
export const privacyRecords = (store: EventStore["Service"]) => {
  const records: Array<Share> = [];
  const privacy = store.memoryPrivacy;
  privacy.bindShares(Effect.sync(() => records));

  const publish = (target: ShareTarget, status: "live" | "expired" | "revoked" = "live") =>
    privacy.serialize(
      Effect.gen(function* () {
        if (!privacy.allowsTarget(yield* store.model, target)) return false;

        records.push(
          new Share({
            id: ShareId.make(`share-${records.length}`),
            target,
            issuer: "https://polaris.invalid",
            person: new SharePerson({
              id: PersonId.make("reader"),
              login: "reader",
              name: "Reader",
              avatarUrl: null,
              commitEmail: null,
            }),
            role: "commenter",
            grant: ["read"],
            createdAt: "2026-01-01T00:00:00.000Z",
            expiresAt:
              status === "expired" ? "2026-01-02T00:00:00.000Z" : "2099-01-01T00:00:00.000Z",
            revokedAt: status === "revoked" ? "2026-01-02T00:00:00.000Z" : null,
          })
        );

        return true;
      })
    );

  return {
    publish,
    expose: (id: Parameters<typeof privacy.recordExposure>[0]) =>
      privacy.serialize(privacy.recordExposure(id)),
  };
};
