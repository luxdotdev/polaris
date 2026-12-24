/**
 * Remote Agents over IPC (ENG-1187, ADR 0124): a Host's route as Settings shows it, and the
 * steps that run in the main process, where the Account's session token and the Polaris
 * Gateway's registration stay (apps/gateway/README.md, Turning the route on).
 */
import { PermissionMode, RemoteAgentGrant } from "@polaris/protocol";
import { Schema } from "effect";

const OnHost = { hostKey: Schema.String.check(Schema.isMinLength(1)) };

const GrantChoice = { grant: RemoteAgentGrant, permissionMode: Schema.NullOr(PermissionMode) };

export const RemoteAgentsRequestInputs = {
  "remoteAgents.status": Schema.Struct(OnHost),
  /** Registers the Host with the gateway as `accountId`'s person, then turns the route on. */
  "remoteAgents.enable": Schema.Struct({
    ...OnHost,
    ...GrantChoice,
    accountId: Schema.String.check(Schema.isMinLength(1)),
  }),
  /** Off on the Host first, so every Remote Agent is cut at once; then unregisters. */
  "remoteAgents.disable": Schema.Struct(OnHost),
  /** Written only while the Host holds `expected`; otherwise the answer is what it holds. */
  "remoteAgents.setGrant": Schema.Struct({
    ...OnHost,
    ...GrantChoice,
    expected: Schema.Struct(GrantChoice),
  }),
  /** Removes one Remote Agent on the Account Server: its token works until it expires, plus a short clock allowance. */
  "remoteAgents.revoke": Schema.Struct({
    ...OnHost,
    agentId: Schema.String.check(Schema.isMinLength(1)),
  }),
} as const;

export type RemoteAgentsMethod = keyof typeof RemoteAgentsRequestInputs;

/** One Remote Agent the Host admitted, newest use first. */
export interface RemoteAgentView {
  readonly clientId: string;
  readonly name: string;
  /** Its Agent Sessions on this Host that aren't archived. */
  readonly sessions: number;
  readonly lastUsedAt: string;
  /**
   * The Account Server's id for it, which revoking takes; null once it was removed, or for
   * every agent while the view's `accessKnown` is false.
   */
  readonly agentId: string | null;
}

export interface RemoteAgentsView {
  readonly state: "on" | "off";
  /** On, and the Host reached the relay the gateway dials. */
  readonly connected: boolean;
  /** "Polaris Cloud", or the gateway's host when it is another. */
  readonly gatewayLabel: string;
  /** The Account the route admits while on; null while off. */
  readonly account: { readonly login: string; readonly serverLabel: string } | null;
  /** Whether that Account is signed in here, so its agents can be revoked from here. */
  readonly accountHere: boolean;
  /** Whether the Account Server said which agents can still renew their access; false when it couldn't be read. */
  readonly accessKnown: boolean;
  readonly grant: RemoteAgentGrant;
  readonly permissionMode: PermissionMode | null;
  /** The name Remote Agents call this Host by; null while off. */
  readonly hostName: string | null;
  readonly agents: ReadonlyArray<RemoteAgentView>;
}

export type RemoteAgentsRequestOutputs = {
  readonly [M in RemoteAgentsMethod]: RemoteAgentsView;
};
