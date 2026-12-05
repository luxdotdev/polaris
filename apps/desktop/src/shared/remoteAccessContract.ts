/**
 * Remote Access over IPC (Settings → Hosts, ENG-400): each forwards the Daemon RPC of the same
 * name on that Host, so a remote Host's switch works over its existing link.
 */
import type { RemoteAccessStatus } from "@polaris/protocol";
import { Schema } from "effect";
import type { Plain } from "./api.ts";
import type { RemoteAgentsRequestOutputs } from "./remoteAgentsContract.ts";

const OnHost = Schema.Struct({ hostKey: Schema.String.check(Schema.isMinLength(1)) });

export const RemoteAccessRequestInputs = {
  "remoteAccess.status": OnHost,
  "remoteAccess.enable": OnHost,
  "remoteAccess.disable": OnHost,
} as const;

export type RemoteAccessMethod = keyof typeof RemoteAccessRequestInputs;

/**
 * Every Tailscale request answers with the Host's Remote Access as Tailscale reports it; the
 * Remote agents route, the card's other row, answers its own view.
 */
export type RemoteAccessRequestOutputs = {
  readonly [M in RemoteAccessMethod]: Plain<RemoteAccessStatus>;
} & RemoteAgentsRequestOutputs;
