import { Context, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { accountUi } from "../../ui/index.ts";
import { AccountsApi } from "../api/definition.ts";
import { HandlersLive } from "../api/handlers.ts";
import { AUTH_BASE_PATH, type AuthOptions, authFor } from "../auth/index.ts";
import { type AccountsConfig, issuesMcpTokens } from "../config.ts";
import type { Database } from "../db/index.ts";
import { remoteAgentPages } from "../remoteAgents/pages.ts";
import { webAppRoutes } from "../webApp/index.ts";
import { pages } from "./pages.ts";
import { PollClock, type PollTiming } from "./pollClock.ts";
import { Accounts, ShareChanges } from "./services.ts";

const METADATA_PATH = "/.well-known/oauth-authorization-server";

/** RFC 8414 metadata: Better Auth serves the root path; the path-inserted one answers the same. */
const AUTHORIZATION_SERVER_METADATA = new Set([METADATA_PATH, `${METADATA_PATH}${AUTH_BASE_PATH}`]);

export interface ServerOptions extends AuthOptions {
  /** The long-polls' clock; the real one by default. */
  readonly pollTiming?: PollTiming;
}

/** One Account Server: Better Auth under `/api/auth`, the browser pages, and the `/v1` API. */
export const accountServer = (
  config: AccountsConfig,
  db: Database,
  { pollTiming = PollClock.defaultValue(), ...options }: ServerOptions = {}
) => {
  const events = new EventTarget();

  const auth = authFor(config, db, {
    ...options,
    sessionEnded: (id) => {
      events.dispatchEvent(new Event(id));
    },
  });

  const services = Context.make(Accounts, { config, db, auth }).pipe(
    Context.add(ShareChanges, ShareChanges.make(events)),
    Context.add(PollClock, pollTiming)
  );

  const routes = HttpApiBuilder.layer(AccountsApi).pipe(
    Layer.provide(HandlersLive),
    Layer.provide([Layer.succeedContext(services), HttpServer.layerServices])
  );

  const api = HttpRouter.toWebHandler(routes);
  const page = pages(config, auth, db);
  const web = webAppRoutes(config, auth, db, events, pollTiming);
  const remoteOn = issuesMcpTokens(config);
  const remotePage = remoteAgentPages(config, auth, db);

  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;

    const webResponse = await web(request);

    if (webResponse) return webResponse;

    if (path === AUTH_BASE_PATH || path.startsWith(`${AUTH_BASE_PATH}/`)) {
      const response = await auth.handler(request);

      if (path === `${AUTH_BASE_PATH}/jwks` && response.ok)
        response.headers.set("cache-control", "public, max-age=60, must-revalidate");

      return response;
    }

    if (path === "/healthz") return new Response("ok");

    if (remoteOn && AUTHORIZATION_SERVER_METADATA.has(path))
      return auth.handler(new Request(new URL(METADATA_PATH, request.url).toString(), request));

    if (!remoteOn && path.startsWith("/v1/remote-agents"))
      return new Response("Not Found", { status: 404 });

    if (path === "/account" || path.startsWith("/account/")) {
      const ui = await accountUi(request, { origin: config.origin });

      if (ui) return ui;
    }

    const answered = (await page(request)) ?? (remoteOn ? await remotePage(request) : undefined);

    return answered ?? api.handler(request, services);
  };

  return { fetch, auth, dispose: api.dispose };
};
