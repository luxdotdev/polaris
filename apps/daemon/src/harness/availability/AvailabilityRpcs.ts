/** Handlers for `harness.availability` and `harness.watchAvailability`. */
import {
  HarnessAvailability,
  HarnessAvailabilityQuery,
  HostHarnesses,
  WatchHarnessAvailability,
} from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { type Rpc, RpcGroup } from "effect/rpc";
import { holdsUserAccess } from "../../userAccess/connection.ts";
import { Availability, HarnessSignIn } from "./Availability.ts";

export class AvailabilityRpcs extends RpcGroup.make(
  HarnessAvailabilityQuery,
  WatchHarnessAvailability
) {}

const withoutSignInCommands = (report: HostHarnesses) =>
  new HostHarnesses({
    checkedAt: report.checkedAt,
    harnesses: report.harnesses.map((row) =>
      row.signInArgv === null
        ? row
        : new HarnessAvailability({
            harness: row.harness,
            status: row.status,
            version: row.version,
            minVersion: row.minVersion,
            signInKind: row.signInKind,
            connectedProviders: row.connectedProviders ?? null,
            olderThanTested: row.olderThanTested,
            detail: row.detail,
            signInArgv: null,
            permissionModes: row.permissionModes,
          })
    ),
  });

const visibleTo = (client: Rpc.ServerClient, report: HostHarnesses) =>
  holdsUserAccess(client.annotations) ? report : withoutSignInCommands(report);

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
      "harness.availability": ({ refresh }, { client }) =>
        Effect.map(read(client, refresh), (report) => visibleTo(client, report)),
      "harness.watchAvailability": (_input, { client }) =>
        Stream.unwrap(
          Effect.as(
            read(client, false),
            availability.changes.pipe(Stream.map((report) => visibleTo(client, report)))
          )
        ),
    };
  })
);
