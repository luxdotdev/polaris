/** The Remote agents row's fixtures: an Account, the route off and on, and each state's input. */
import type {
  PolarisAccountsView,
  PolarisAccountView,
} from "../../../../../shared/accountsContract.ts";
import type { RemoteAgentsView } from "../../../../../shared/remoteAgentsContract.ts";
import type { PhaseInput } from "../model.ts";

export const NOW = Date.parse("2026-12-05T12:00:00.000Z");

export const ACCOUNT: PolarisAccountView = {
  id: "a1",
  server: "https://auth.polaris.lux.dev",
  serverLabel: "Polaris Cloud",
  isPolarisCloud: true,
  login: "octocat",
  name: null,
  avatar: null,
  commitEmail: "octocat@example.com",
  commitEmails: [],
  signedInAt: NOW,
  signedOutAt: null,
};

export const accountsOf = (
  list: ReadonlyArray<PolarisAccountView>,
  signingIn = false
): PolarisAccountsView => ({
  storageAvailable: true,
  accounts: list,
  workspaces: {},
  signIn: signingIn ? { kind: "browser", server: ACCOUNT.server } : null,
  failure: null,
});

export const OFF: RemoteAgentsView = {
  state: "off",
  connected: false,
  gatewayLabel: "Polaris Cloud",
  account: null,
  accountHere: false,
  accessKnown: false,
  grant: [],
  permissionMode: null,
  hostName: null,
  agents: [],
};

export const ON: RemoteAgentsView = {
  ...OFF,
  state: "on",
  connected: true,
  account: { login: "octocat", serverLabel: "Polaris Cloud" },
  accountHere: true,
  accessKnown: true,
  grant: ["read", "start"],
  permissionMode: "supervised",
  hostName: "studio",
  agents: [
    {
      clientId: "https://claude.ai/oauth/polaris-client.json",
      name: "Claude",
      sessions: 2,
      lastUsedAt: "2026-12-05T09:00:00.000Z",
      agentId: "agent-1",
    },
    {
      clientId: "https://cursor.example/client.json",
      name: "Cursor",
      sessions: 0,
      lastUsedAt: "2026-12-04T12:00:00.000Z",
      agentId: null,
    },
  ],
};

/** On, with the Account Server out of reach: whether its agents still have access isn't known. */
export const UNREAD: RemoteAgentsView = {
  ...ON,
  accessKnown: false,
  agents: ON.agents.map((agent) => ({ ...agent, agentId: null })),
};

export const BASE: PhaseInput = {
  online: true,
  userAccess: true,
  view: OFF,
  accounts: accountsOf([ACCOUNT]),
  turningOn: false,
  readFailure: null,
  failure: null,
};

/** Every state the criteria name, and the ones around them, in the order a user meets them. */
export const STATES: ReadonlyArray<readonly [string, Partial<PhaseInput>]> = [
  ["Off, signed out", { accounts: accountsOf([]) }],
  ["Signing in", { accounts: accountsOf([], true) }],
  ["Off, signed in", {}],
  ["Turning on", { turningOn: true }],
  ["On", { view: ON }],
  ["On, access unknown", { view: UNREAD }],
  ["On, no agents yet", { view: { ...ON, agents: [] } }],
  ["Error", { failure: "Another of your hosts is called studio. Rename this host and try again." }],
  ["Host offline", { online: false, view: ON }],
  ["No user access", { userAccess: false }],
  ["Couldn't check", { view: null, readFailure: "The host didn't answer" }],
];
