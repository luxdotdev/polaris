/** Handlers for `harness.availability` and `harness.watchAvailability`. */
import { HarnessAvailabilityQuery, WatchHarnessAvailability } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { type Rpc, RpcGroup } from "effect/rpc";
import { holdsUserAccess } from "../../userAccess/connection.ts";
import { Availability, HarnessSignIn } from "./Availability.ts";

export class AvailabilityRpcs extends RpcGroup.make(
  HarnessAvailabilityQuery,
  WatchHarnessAvailability
) {}

/** Requires `Availability`; with `HarnessSignIn`, a refresh also forgets refused sign-ins. */
export const AvailabilityRpcsLive = AvailabilityRpcs.toLayer(
  Effect.gen(function* () {
    const availability = yield* Availability;
    const signIn = yield* Effect.serviceOption(HarnessSignIn);

    const read = (client: Rpc.ServerClient, refresh: boolean) =>
      Effect.suspend(() => {
        if (!holdsUserAccess(client.annotations)) return availability.get("cache-only");

        if (!refresh) return availability.get(false);

        // A Client refreshes after a sign-in terminal exits, so it also forgets refused sign-ins.
        return Option.isSome(signIn) ? signIn.value.recheck : availability.get(true);
      });

    return {
      "harness.availability": ({ refresh }, { client }) => read(client, refresh),
      "harness.watchAvailability": (_input, { client }) =>
        Stream.unwrap(Effect.as(read(client, false), availability.changes)),
    };
  })
);
