/** Handlers for `harness.availability` and `harness.watchAvailability`. */
import {
  HarnessAvailability,
  HarnessAvailabilityQuery,
  HostHarnesses,
  WatchHarnessAvailability,
} from "@polaris/protocol";
import { Context, Effect, Option, Stream } from "effect";
import { type Rpc, RpcGroup } from "effect/rpc";
import { ClientCapabilities } from "../../engine/clientCapabilities.ts";
import { holdsUserAccess } from "../../userAccess/connection.ts";
import { Availability, HarnessSignIn } from "./Availability.ts";

export class AvailabilityRpcs extends RpcGroup.make(
  HarnessAvailabilityQuery,
  WatchHarnessAvailability
) {}

const knowsUnsupported = (client: Rpc.ServerClient) =>
  (Context.getOrUndefined(client.annotations, ClientCapabilities) ?? []).includes(
    "harness.unsupported-status"
  );

/** `report` as `client` may see it: sign-in commands need user access, `unsupported` a new Client. */
const visibleTo = (client: Rpc.ServerClient, report: HostHarnesses) => {
  const hidesSignIn = !holdsUserAccess(client.annotations);
  const hidesUnsupported = !knowsUnsupported(client);

  return new HostHarnesses({
    checkedAt: report.checkedAt,
    harnesses: report.harnesses.map((row) => {
      const older = hidesUnsupported && row.status === "unsupported";

      if (!older && !(hidesSignIn && row.signInArgv !== null)) return row;

      return new HarnessAvailability({
        harness: row.harness,
        status: older ? "not-installed" : row.status,
        version: row.version,
        minVersion: row.minVersion,
        signInKind: row.signInKind,
        connectedProviders: row.connectedProviders ?? null,
        olderThanTested: row.olderThanTested,
        detail: row.detail,
        signInArgv: hidesSignIn ? null : row.signInArgv,
        permissionModes: row.permissionModes,
      });
    }),
  });
};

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
