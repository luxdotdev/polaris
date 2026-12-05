import { eq } from "drizzle-orm";
import { Option, Schema } from "effect";
import { AUTH_BASE_PATH, type Auth } from "../auth/index.ts";
import type { AccountsConfig } from "../config.ts";
import type { Database } from "../db/index.ts";
import { oauthClient } from "../db/oauth.ts";
import { escape, html, startSignIn } from "../server/pages.ts";
import { OAUTH_CONSENT_PATH, OAUTH_SIGN_IN_PATH } from "./plugin.ts";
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

const AnsweredConsent = Schema.Struct({ url: Schema.String });

/** Records the person's answer through Better Auth, which sends the browser back to the client. */
const answerConsent = async (config: AccountsConfig, auth: Auth, request: Request, url: URL) => {
  if (request.headers.get("origin") !== config.origin) return notAllowed();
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

/** The client as the consent page shows it: its own name beside the host it is really served from. */
const clientCard = async (db: Database, clientId: string, redirectUri: string | null) => {
  const [client] = await db
    .select({ name: oauthClient.name, icon: oauthClient.icon })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId));

  if (client === undefined) return undefined;
  const host = hostOf(clientId);
  const back = redirectUri === null || !URL.canParse(redirectUri) ? null : new URL(redirectUri);
  const logo = client.icon?.startsWith("https://") === true ? client.icon : null;

  const returns =
    back === null
      ? ""
      : LOOPBACK.has(back.hostname)
        ? "<p>It finishes in an app on this computer.</p>"
        : back.host === host
          ? ""
          : `<p>It finishes at <strong>${escape(back.host)}</strong>.</p>`;

  return `${logo === null ? "" : `<img src="${escape(logo)}" alt="" width="48" height="48" referrerpolicy="no-referrer">`}<h1>Connect ${escape(client.name ?? host)} to Polaris?</h1><p>From <strong>${escape(host)}</strong>. The name is the agent's own; check the address.</p>${returns}`;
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
  const session = await auth.api.getSession({ headers: request.headers });
  const query = url.searchParams;
  const card = await clientCard(db, query.get("client_id") ?? "", query.get("redirect_uri"));

  if (session === null || card === undefined) return startAgain();
  const gateway = hostOf(query.get("resource") ?? config.mcpResources[0] ?? null);

  return html(
    "Connect a remote agent",
    `${card}<p>Signed in as @${escape(session.user.login)}.</p><p>This agent can start and follow agent sessions on the hosts where you turned remote agents on, and <strong>${escape(gateway)}</strong> can read what it sends and receives.</p><form method="post"><button name="action" value="accept">Connect</button><button name="action" value="deny">Refuse</button></form>`
  );
};

const when = (date: Date | null) => (date === null ? "never" : date.toISOString().slice(0, 10));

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

  const rows = agents.map(
    (agent) =>
      `<li><strong>${escape(agent.name)}</strong> <span class="subtle">${escape(hostOf(agent.clientId))}</span><br><span class="subtle">Connected ${when(agent.connectedAt)} · last used ${when(agent.lastUsedAt)}</span><form method="post"><button name="agent" value="${escape(agent.agentId)}">Disconnect</button></form></li>`
  );

  return html(
    "Remote agents",
    `<h1>Remote agents</h1><p>Signed in as @${escape(session.user.login)}.</p>${
      rows.length === 0
        ? "<p>No remote agents are connected.</p>"
        : `<ul>${rows.join("")}</ul><p class="subtle">A disconnected agent stops within 15 minutes.</p>`
    }`
  );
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
