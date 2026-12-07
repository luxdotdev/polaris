/** Handlers for `harness.availability` and `harness.watchAvailability`. */
import { HarnessAvailabilityQuery, WatchHarnessAvailability } from "@polaris/protocol";
import { Effect, Option } from "effect";
import { RpcGroup } from "effect/rpc";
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

    return {
      // A Client refreshes after a sign-in terminal exits, so it also forgets refused sign-ins.
      "harness.availability": ({ refresh }, { client }) => {
        if (!refresh) return availability.get(false);

        if (!holdsUserAccess(client.annotations)) return availability.get("cache-only");

        return Option.isSome(signIn) ? signIn.value.recheck : availability.get(true);
      },
      "harness.watchAvailability": () => availability.changes,
    };
  })
);
