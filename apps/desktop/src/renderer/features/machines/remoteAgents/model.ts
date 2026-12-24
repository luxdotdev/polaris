/**
 * The Remote agents route's copy and states (ENG-1187, ADR 0124): what the row says in each
 * state, which Grant choices it offers, and which Account turns it on.
 */
import {
  GATEWAY_MCP_PATH,
  PermissionMode,
  POLARIS_CLOUD_GATEWAY_URL,
  type RemoteAgentGrant,
  type RemoteAgentGrantKind,
} from "@polaris/protocol";
import { Schema } from "effect";
import type {
  PolarisAccountsView,
  PolarisAccountView,
} from "../../../../shared/accountsContract.ts";
import type { RemoteAgentsView, RemoteAgentView } from "../../../../shared/remoteAgentsContract.ts";
import { ago } from "../model.ts";

/** Every state the row can be in, in the order the row decides them. */
export type Phase =
  | { readonly kind: "checking" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "offline"; readonly was: RemoteAgentsView | null }
  | { readonly kind: "no-access" }
  | { readonly kind: "signed-out"; readonly signingIn: boolean }
  | { readonly kind: "turning-on" }
  | { readonly kind: "off"; readonly account: PolarisAccountView }
  | { readonly kind: "on"; readonly view: RemoteAgentsView }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly account: PolarisAccountView | null;
    };

export interface PhaseInput {
  readonly online: boolean;
  /** This Desktop App holds user access on the Host; the route's RPCs need it. */
  readonly userAccess: boolean;
  readonly view: RemoteAgentsView | null;
  readonly accounts: PolarisAccountsView | null;
  readonly turningOn: boolean;
  /** The last read failed with this, until a read answers. */
  readonly readFailure: string | null;
  /** The last switch failed with this, until the next try or the route is seen on. */
  readonly failure: string | null;
  /** A read answered on this visit; false while `view` is only an earlier visit's. */
  readonly confirmed?: boolean;
}

/** The gateway only takes Polaris Cloud's accounts: the first one signed in turns the route on. */
export const routeAccount = (accounts: PolarisAccountsView | null): PolarisAccountView | null =>
  accounts?.accounts.find((a) => a.isPolarisCloud && a.signedOutAt === null) ?? null;

/** Offline, then a route that is on, then what the user lacks, then what is in flight. */
export const phaseOf = (input: PhaseInput): Phase => {
  if (!input.online) return { kind: "offline", was: input.view };

  // A read that failed before this visit confirmed the route says so, even over an older view.
  if (input.view !== null && input.confirmed === false && input.readFailure !== null)
    return { kind: "failed", message: input.readFailure };

  if (input.view?.state === "on") return { kind: "on", view: input.view };

  if (!input.userAccess) return { kind: "no-access" };

  if (input.view === null)
    return input.readFailure === null
      ? { kind: "checking" }
      : { kind: "failed", message: input.readFailure };

  if (input.turningOn) return { kind: "turning-on" };
  const account = routeAccount(input.accounts);

  if (account === null)
    return { kind: "signed-out", signingIn: (input.accounts?.signIn ?? null) !== null };

  if (input.failure !== null) return { kind: "error", message: input.failure, account };

  return { kind: "off", account };
};

const agents = (n: number) => `${n} agent${n === 1 ? "" : "s"}`;

/** The mono line under "Remote agents". */
export const stateLine = (phase: Phase): string => {
  switch (phase.kind) {
    case "checking":
      return "Checking…";
    case "failed":
      return `Couldn't check · ${phase.message}`;
    case "offline":
      return phase.was?.state === "on" ? "On · host offline" : "Host offline";
    case "no-access":
      return "Off · needs user access";
    case "signed-out":
      return phase.signingIn ? "Signing in…" : "Off · sign in to turn on";
    case "turning-on":
      return "Turning on…";
    case "off":
      return `Off · as ${phase.account.login}`;
    case "error":
      return "Couldn't turn on";
    case "on":
      return phase.view.connected ? `On · ${agents(phase.view.agents.length)}` : "On · connecting…";
  }
};

/** Said in every state: the gateway reads the traffic, which the relay never does. */
export const disclosure = (gatewayLabel = "Polaris Cloud") =>
  `${gatewayLabel} can read what remote agents send and receive on this host: prompts, replies and transcripts. It keeps only metadata.`;

/** Where the user points a Remote Agent, like Claude, to reach their hosts. */
export const MCP_URL = `${POLARIS_CLOUD_GATEWAY_URL}${GATEWAY_MCP_PATH}`;

/** What the row says under the disclosure, if anything. */
export const noteOf = (phase: Phase): string | null => {
  switch (phase.kind) {
    case "offline":
      return "Change remote agents when this host is back online.";
    case "no-access":
      return "Only a desktop app with user access on this host can turn remote agents on.";
    case "signed-out":
      return phase.signingIn
        ? "Finish signing in in your browser."
        : "Sign in to your Polaris account first: remote agents act as you.";
    case "error":
      return phase.message;
    default:
      return null;
  }
};

/** Whether the switch can be flipped in this state. */
export const switchable = (phase: Phase, busy: boolean): boolean => {
  if (busy) return false;

  return (
    phase.kind === "on" ||
    phase.kind === "off" ||
    (phase.kind === "error" && phase.account !== null)
  );
};

/** Read is always held, so it is said in copy, never offered as a choice. */
export const READ_HELD = {
  title: "Read workspaces and agent sessions",
  caption: "Always. Approvals, secrets and settings stay yours.",
} as const;

/** The Grant's choices beyond read, each a toggle row. */
export const GRANT_CHOICES: ReadonlyArray<{
  readonly kind: Exclude<RemoteAgentGrantKind, "read">;
  readonly title: string;
  readonly caption: string;
}> = [
  { kind: "start", title: "Start agent sessions", caption: "In this host's workspaces, as you" },
  {
    kind: "turn",
    title: "Send turns",
    caption: "Only to agent sessions a remote agent started",
  },
];

export const PERMISSION_CAPTION = "For agent sessions remote agents start";

export const toggled = (
  grant: RemoteAgentGrant,
  kind: RemoteAgentGrantKind,
  on: boolean
): RemoteAgentGrant => {
  if (kind === "read") return grant;
  const rest = grant.filter((k) => k !== kind);

  return on ? [...rest, kind] : rest;
};

export const PERMISSION_CHOICES: ReadonlyArray<{
  readonly value: PermissionMode | "default";
  readonly label: string;
}> = [
  { value: "default", label: "Host default" },
  { value: "plan", label: "Plan" },
  { value: "supervised", label: "Supervised" },
  { value: "auto-edits", label: "Auto edits" },
  { value: "auto", label: "Auto" },
  { value: "full-access", label: "Full access" },
];

const isMode = Schema.is(PermissionMode);

/** The select's value as a Permission Mode; "default" is the Host's own. */
export const permissionModeOf = (value: string): PermissionMode | null =>
  isMode(value) ? value : null;

const sessions = (n: number) => `${n} agent session${n === 1 ? "" : "s"}`;

/** "2 agent sessions · last used 3h ago" */
export const agentCaption = (agent: RemoteAgentView, now: number): string => {
  const at = Date.parse(agent.lastUsedAt);
  const used = Number.isNaN(at) ? "" : ` · last used ${ago(now - at)}`;

  return `${sessions(agent.sessions)}${used}`;
};

/** Why an agent has no Revoke: its Account isn't signed in here or can't be read, or it was removed. */
export const revokeNote = (agent: RemoteAgentView, view: RemoteAgentsView): string | null => {
  if (!view.accountHere) return `Sign in as ${view.account?.login ?? "its account"} to revoke`;

  if (!view.accessKnown) return "Can't check its access right now";

  return agent.agentId === null ? "Revoked · can't renew its access" : null;
};

/** Whether two Grants and Permission Modes are the same, in any order (V-341). */
export const sameGrant = (
  a: Pick<RemoteAgentsView, "grant" | "permissionMode">,
  b: Pick<RemoteAgentsView, "grant" | "permissionMode">
): boolean =>
  a.permissionMode === b.permissionMode &&
  a.grant.length === b.grant.length &&
  a.grant.every((kind) => b.grant.includes(kind));
