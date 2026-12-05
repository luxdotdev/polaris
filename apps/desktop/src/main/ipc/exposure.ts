/**
 * Desktop Exposure calls (ENG-1091): only on a Host whose Daemon has the `exposure` capability.
 * This app's connection is the user's, so a probe sent here is the user's own, never gated.
 */
import type { LiveSession } from "@polaris/client";
import { EXPOSURE_CAPABILITY, ExposureError, Unsupported } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RequestInput, SubscriptionInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";

type Tagged = { readonly _tag: string; readonly message: string };

/** A refusal keeps its code and fix; an older Daemon names the upgrade. */
export const toExposureIpcError = (error: Tagged): IpcError => {
  if (Schema.is(ExposureError)(error))
    return { code: error.code, message: error.message, fix: error.fix };

  if (Schema.is(Unsupported)(error))
    return { code: "Unsupported", message: "Exposure needs a newer daemon on this host" };

  return toIpcError(error);
};

const live = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.flatMap((session): Effect.Effect<LiveSession, Unsupported> =>
      session.capabilities.includes(EXPOSURE_CAPABILITY)
        ? Effect.succeed(session)
        : Effect.fail(new Unsupported({ capability: EXPOSURE_CAPABILITY }))
    )
  );

export const exposureHandlers = {
  "exposure.probe": ({ hostKey, ...input }: RequestInput<"exposure.probe">) =>
    live(hostKey).pipe(
      Effect.flatMap((session) => session.client["exposure.probe"](input)),
      Effect.mapError(toExposureIpcError)
    ),
};

/** The feed ends with its connection; the renderer opens it again on the next epoch. */
export const exposureOpeners = {
  "exposure.watch": ({ hostKey, ...input }: SubscriptionInput<"exposure.watch">) =>
    Stream.unwrap(
      Effect.map(live(hostKey), (session) => session.client["exposure.watch"](input))
    ).pipe(Stream.mapError(toExposureIpcError)),
};
