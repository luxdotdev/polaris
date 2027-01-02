import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { eq } from "drizzle-orm";
import { Option, Redacted, Schema } from "effect";
import { AUTH_BASE_PATH, type Auth } from "../auth/index.ts";
import type { AccountsConfig } from "../config.ts";
import type { Database } from "../db/index.ts";
import { oauthClient } from "../db/oauth.ts";
import { escape, html, startSignIn } from "../server/pages.ts";
import { ACCESS_TOKEN_TTL_S, OAUTH_CONSENT_PATH, OAUTH_SIGN_IN_PATH } from "./plugin.ts";
import { listAgents, revokeAgent } from "./store.ts";

const REMOTE_AGENTS_PATH = "/remote-agents";

const SIGNED_IN_PATH = "/oauth/signed-in";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const hostOf = (raw: string | null) => (raw !== null && URL.canParse(raw) ? new URL(raw).host : "");

const redirect = (location: string, from?: Response, status = 302) => {
  const headers = new Headers({ location, "cache-control": "no-store" });

  for (const cookie of from?.headers.getSetCookie() ?? []) headers.append("set-cookie", cookie);

  return new Response(null, { status, headers });
};

const notAllowed = () => html("Not allowed", "<p>Not allowed.</p>", 403);

const startAgain = () =>
  html(
    "Can't connect",
    "<p>This request has expired or wasn't from your agent. Connect again from the agent.</p>",
    400
  );

/** Whether one consent page can describe the request: gateways, or the Telemetry MCP by itself. */
const describable = (config: AccountsConfig, resources: readonly string[]) =>
  resources.length === 1 ||
  (resources.length > 1 && !resources.some((resource) => resource === config.telemetryMcpResource));

const AnsweredConsent = Schema.Struct({ url: Schema.String });

/** Records the person's answer through Better Auth, which sends the browser back to the client. */
const answerConsent = async (config: AccountsConfig, auth: Auth, request: Request, url: URL) => {
  if (request.headers.get("origin") !== config.origin) return notAllowed();

  if (!describable(config, url.searchParams.getAll("resource"))) return startAgain();
  const action = new URLSearchParams(await request.text()).get("action");

  const answered = await auth.handler(
    new Request(`${config.origin}${AUTH_BASE_PATH}/oauth2/consent`, {
      method: "POST",
      headers: {
        cookie: request.headers.get("cookie") ?? "",
        origin: config.origin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ accept: action === "accept", oauth_query: url.search.slice(1) }),
    })
  );

  const body = Schema.decodeUnknownOption(AnsweredConsent)(await answered.json().catch(() => null));

  return Option.match(body, {
    onNone: startAgain,
    onSome: ({ url: next }) => redirect(next, answered),
  });
};

export interface ConsentView {
  readonly name: string;
  readonly host: string;
  readonly logo: string | null;
  readonly redirectUri: string | null;
  readonly login: string;
  readonly gateways: readonly string[];
  /** Asks only to read Product Telemetry (ADR 0171), which reaches no Host and no gateway. */
  readonly telemetry: boolean;
  /** Whether the authorization asked for `offline_access`, the only way it gets a refresh token. */
  readonly renews: boolean;
}

/** True when a space-separated OAuth `scope` asks for `offline_access`. */
export const asksOffline = (scope: string | null) =>
  (scope ?? "").split(" ").includes("offline_access");

const TOKEN_MINUTES = ACCESS_TOKEN_TTL_S / 60;

const TOKEN_EXPIRES =
  "the access token it already holds keeps working until it expires, plus a short allowance for clock differences.";

const TOKEN_LINGERS = `${TOKEN_EXPIRES} Agent sessions it started keep running.`;

const WEB_SCHEMES = new Set(["http:", "https:"]);

/** Where the browser goes after Connect or Cancel: a web host, an app on this computer, or a scheme's app. */
const returnsTo = (redirectUri: string | null) => {
  if (redirectUri === null || !URL.canParse(redirectUri)) return "";
  const back = new URL(redirectUri);

  if (!WEB_SCHEMES.has(back.protocol))
    return `<p>After you choose, this browser opens an app that handles <strong>${escape(back.protocol)}</strong> links.</p>`;

  const where = LOOPBACK.has(back.hostname)
    ? `an app on this computer (<strong>${escape(back.host)}</strong>)`
    : `<strong>${escape(back.host)}</strong>`;

  return `<p>After you choose, this browser goes back to ${where}.</p>`;
};

/** Names each gateway host in bold: "a", "a and b", "a, b and c". */
const listed = (hosts: readonly string[]) => {
  const bold = hosts.map((host) => `<strong>${escape(host)}</strong>`);
  const last = bold.pop();

  return bold.length === 0 ? (last ?? "") : `${bold.join(", ")} and ${last}`;
};

const gatewayReads = (gateways: readonly string[]) =>
  gateways.length === 0
    ? "<p>Its calls and their results pass through the Polaris gateway, which can read them.</p>"
    : `<p>Its calls and their results pass through the Polaris gateway, so ${listed(gateways)} can read them.</p>`;

const tokenLife = (renews: boolean, lingers: string) =>
  renews
    ? `<p>Its access token lasts ${TOKEN_MINUTES} minutes, and the agent can renew it without asking you again. Disconnect it any time on <a href="${REMOTE_AGENTS_PATH}">Remote agents</a>: it can't renew its access after that, and ${lingers}</p>`
    : `<p>Its access token lasts ${TOKEN_MINUTES} minutes; after that the agent has to connect again. Disconnect it any time on <a href="${REMOTE_AGENTS_PATH}">Remote agents</a>: ${lingers}</p>`;

const agentAccess = (gateways: readonly string[]) =>
  `<p>This agent can start and follow agent sessions on the hosts where you turned remote agents on.</p>${gatewayReads(gateways)}`;

const TELEMETRY_ACCESS =
  "<p>It can read Polaris's Product Telemetry dashboards, if your account may open them. It can't change anything or reach your hosts.</p>";

/** The consent page's body: the client by its own name beside its real host, the gateway and the token's life. */
export const consentBody = (view: ConsentView) =>
  `${view.logo === null ? "" : `<img src="${escape(view.logo)}" alt="" width="48" height="48" referrerpolicy="no-referrer">`}<h1>Connect ${escape(view.name)} to Polaris?</h1><p>From <strong>${escape(view.host)}</strong>. The name is the agent's own; check the address.</p><p>Signed in as @${escape(view.login)}.</p>${view.telemetry ? TELEMETRY_ACCESS : agentAccess(view.gateways)}${tokenLife(view.renews, view.telemetry ? TOKEN_EXPIRES : TOKEN_LINGERS)}${returnsTo(view.redirectUri)}<form method="post"><button name="action" value="accept">Connect</button><button name="action" value="deny">Cancel</button></form>`;

/** The client as the consent page shows it, or undefined when it isn't registered. */
const clientOf = async (db: Database, clientId: string) => {
  const [client] = await db
    .select({ name: oauthClient.name, icon: oauthClient.icon })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId));

  if (client === undefined) return undefined;
  const host = hostOf(clientId);

  return {
    name: client.name ?? host,
    host,
    logo: client.icon?.startsWith("https://") === true ? client.icon : null,
  };
};

/** The hosts of every requested resource, deduplicated; every configured one when none is named. */
export const gatewaysOf = (resources: readonly string[], configured: readonly string[]) => {
  const requested = resources.length === 0 ? configured : resources;

  return [...new Set(requested.map(hostOf).filter((host) => host !== ""))];
};

/** `/oauth/consent`: names the client, its host and the gateway; a POST records the answer. */
const consentPage = async (
  config: AccountsConfig,
  auth: Auth,
  db: Database,
  request: Request,
  url: URL
) => {
  if (request.method === "POST") return answerConsent(config, auth, request, url);

  // The page states the query as fact, so only a query this server signed, and lately, is shown.
  if (!(await verifyOAuthQueryParams(url.search.slice(1), Redacted.value(config.secret))))
    return startAgain();

  const session = await auth.api.getSession({ headers: request.headers });
  const query = url.searchParams;
  const client = await clientOf(db, query.get("client_id") ?? "");

  if (session === null || client === undefined) return startAgain();

  const resources = query.getAll("resource");

  if (!describable(config, resources)) return startAgain();

  return html(
    "Connect a remote agent",
    consentBody({
      ...client,
      redirectUri: query.get("redirect_uri"),
      login: session.user.login,
      gateways: gatewaysOf(resources, config.mcpResources),
      telemetry: resources.some((resource) => resource === config.telemetryMcpResource),
      renews: asksOffline(query.get("scope")),
    })
  );
};

const when = (date: Date | null) => (date === null ? "never" : date.toISOString().slice(0, 10));

interface AgentRow {
  readonly agentId: string;
  readonly clientId: string;
  readonly name: string;
  readonly connectedAt: Date | null;
  readonly lastUsedAt: Date | null;
}

/** The remote agents page's body: each agent with Disconnect, or the empty state. */
export const agentsBody = (login: string, agents: readonly AgentRow[]) => {
  const rows = agents.map(
    (agent) =>
      `<li><strong>${escape(agent.name)}</strong> <span class="subtle">${escape(hostOf(agent.clientId))}</span><br><span class="subtle">Connected ${when(agent.connectedAt)} · last used ${when(agent.lastUsedAt)}</span><form method="post"><button name="agent" value="${escape(agent.agentId)}">Disconnect</button></form></li>`
  );

  return `<h1>Remote agents</h1><p>Signed in as @${escape(login)}.</p>${
    rows.length === 0
      ? "<p>No remote agents are connected.</p>"
      : `<ul>${rows.join("")}</ul><p class="subtle">A disconnected agent can't renew its access, and ${TOKEN_LINGERS}</p>`
  }`;
};

/** `/remote-agents`: the person's connected Remote Agents, each with Disconnect. */
const agentsPage = async (config: AccountsConfig, auth: Auth, db: Database, request: Request) => {
  const session = await auth.api.getSession({ headers: request.headers });

  if (session === null) return startSignIn(auth, request, REMOTE_AGENTS_PATH);

  if (request.method === "POST") {
    if (request.headers.get("origin") !== config.origin) return notAllowed();
    const agentId = new URLSearchParams(await request.text()).get("agent") ?? "";
    await revokeAgent(db, session.user.id, agentId);

    return redirect(REMOTE_AGENTS_PATH, undefined, 303);
  }

  const agents = await listAgents(db, session.user.id);

  return html("Remote agents", agentsBody(session.user.login, agents));
};

/**
 * The Remote Agents' browser pages: OAuth sign-in and consent for `mcp()`, and the list of
 * connected agents. Undefined for any other path.
 */
export const remoteAgentPages =
  (config: AccountsConfig, auth: Auth, db: Database) => async (request: Request) => {
    const url = new URL(request.url);

    switch (url.pathname) {
      case OAUTH_SIGN_IN_PATH:
        return startSignIn(auth, request, SIGNED_IN_PATH, url.search.slice(1));
      case SIGNED_IN_PATH:
        return html("Signed in", "<p>You're signed in. Go back to your agent to finish.</p>");
      case OAUTH_CONSENT_PATH:
        return consentPage(config, auth, db, request, url);
      case REMOTE_AGENTS_PATH:
        return agentsPage(config, auth, db, request);
      default:
        return undefined;
    }
  };
