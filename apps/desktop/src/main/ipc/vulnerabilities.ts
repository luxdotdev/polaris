/**
 * Desktop Vulnerabilities calls (ENG-1086): only on a Host whose Daemon has the `vulnerabilities`
 * capability. This app's connection is the user's, so a dismiss sent here is the user's own.
 */
import type { LiveSession } from "@polaris/client";
import { Unsupported, VULNERABILITIES_CAPABILITY, VulnerabilityRefused } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RequestInput, SubscriptionInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";

type Tagged = { readonly _tag: string; readonly message: string };

/** A refusal keeps its code and fix; an older Daemon names the upgrade. */
export const toVulnerabilitiesIpcError = (error: Tagged): IpcError => {
  if (Schema.is(VulnerabilityRefused)(error))
    return { code: error.code, message: error.message, fix: error.fix };

  if (Schema.is(Unsupported)(error))
    return {
      code: "Unsupported",
      message: "Vulnerabilities need a newer daemon on this host",
    };

  return toIpcError(error);
};

const unsupported = () => new Unsupported({ capability: VULNERABILITIES_CAPABILITY });

const supported = (session: LiveSession) =>
  session.capabilities.includes(VULNERABILITIES_CAPABILITY);

/** The Host's live session, refused as Unsupported when its Daemon predates Vulnerabilities. */
const live = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.flatMap((session): Effect.Effect<LiveSession, Unsupported> =>
      supported(session) ? Effect.succeed(session) : Effect.fail(unsupported())
    )
  );

const onHost = <A, E extends Tagged>(
  hostKey: string,
  call: (session: LiveSession) => Effect.Effect<A, E>
) => live(hostKey).pipe(Effect.flatMap(call), Effect.mapError(toVulnerabilitiesIpcError));

export const vulnerabilitiesHandlers = {
  "vulnerabilities.dismiss": ({ hostKey, ...input }: RequestInput<"vulnerabilities.dismiss">) =>
    onHost(hostKey, (session) => session.client["vulnerabilities.dismiss"](input)),
  "vulnerabilities.reopen": ({ hostKey, ...input }: RequestInput<"vulnerabilities.reopen">) =>
    onHost(hostKey, (session) => session.client["vulnerabilities.reopen"](input)),
};

/** The feed ends with its connection; the renderer opens it again on the next epoch. */
export const vulnerabilitiesOpeners = {
  "vulnerabilities.watch": ({ hostKey, ...input }: SubscriptionInput<"vulnerabilities.watch">) =>
    Stream.unwrap(
      Effect.map(live(hostKey), (session) => session.client["vulnerabilities.watch"](input))
    ).pipe(Stream.mapError(toVulnerabilitiesIpcError)),
};
