import { Redacted, Schema } from "effect";
import { MAX_WAIT_S } from "../api/longPoll.ts";
import type { AccountsConfig } from "../config.ts";
import { type Database, migrateDatabase, openDatabase } from "../db/index.ts";
import type { MetadataFetch } from "../remoteAgents/transport.ts";
import { accountServer } from "../server/index.ts";
import { challengeOf } from "../signIn/index.ts";
import { type FakeGitHubUser, startFakeGitHub } from "./fakeGitHub.ts";
import { heldPollClock } from "./pollClock.ts";
import { freshDatabase } from "./postgres.ts";

/** A browser's cookies for one origin; enough for Better Auth's state and session cookies. */
export class CookieJar {
  private readonly cookies = new Map<string, string>();
  keep(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

/** Reads a response body as `schema`, failing the test if it doesn't match. */
export const readJson = async <S extends Schema.ConstraintDecoder<unknown>>(
  response: Response,
  schema: S
) => Schema.decodeUnknownPromise(schema)(await response.json());

/** A random X25519-sized key in base64url, as a device's relay key looks. */
export const randomNoiseKey = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** The Desktop App's loopback redirect in tests; nothing listens there. */
export const LOOPBACK = "http://127.0.0.1:9/callback";

const Token = Schema.Struct({ token: Schema.String });

const randomToken = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const TEST_WEB_ORIGIN = "https://web.example";

export const TEST_WEB_SECRET = "test-only-web-app-confidential-client +&:%";

export interface StartOptions {
  readonly webApp?: boolean;
  /** Simulate HTTPS termination for clients that require a secure issuer. */
  readonly secureOrigin?: boolean;
  /** `MCP_RESOURCES`; empty (the default) leaves MCP OAuth off. */
  readonly mcpResources?: ReadonlyArray<string>;
  /** `TELEMETRY_MCP_RESOURCE`. */
  readonly telemetryMcpResource?: string;
  /** Fills the migrated database before the server starts, as an older deployment left it. */
  readonly prepare?: (db: Database) => Promise<void>;
  readonly telemetryRedirect?: string;
  /** The internet as the server sees it when it fetches a client's metadata document. */
  readonly fetchClientMetadata?: MetadataFetch;
}

/** A whole Account Server on a local port, signing people in through a fake GitHub. */
export const startAccounts = async (options: StartOptions = {}) => {
  const github = startFakeGitHub();
  const database = await freshDatabase();
  // Parallel suites share one Postgres server; leave room for each suite's admin connection too.
  const { db, close } = openDatabase(database.url, { max: 4 });
  await migrateDatabase(db);
  await options.prepare?.(db);

  let handle: (request: Request) => Promise<Response> = async () =>
    new Response(null, { status: 503 });

  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: MAX_WAIT_S + 15,
    fetch: (request) => handle(request),
  });

  const loopback = `http://127.0.0.1:${http.port}`;
  const origin = options.secureOrigin ? "https://accounts.example" : loopback;

  const request = (url: string, init?: RequestInit) => fetch(url.replace(origin, loopback), init);

  const config: AccountsConfig = {
    origin,
    databaseUrl: Redacted.make(database.url),
    secret: Redacted.make(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64")
    ),
    github: {
      clientId: github.clientId,
      clientSecret: Redacted.make(github.clientSecret),
      webUrl: github.url,
      apiUrl: `${github.url}/api/v3`,
    },
    port: http.port ?? 0,
    trustedOrigins: [],
    mcpResources: options.mcpResources ?? [],
    telemetryMcpResource: options.telemetryMcpResource,
    webApp: options.webApp
      ? { origins: [TEST_WEB_ORIGIN], secret: Redacted.make(TEST_WEB_SECRET) }
      : undefined,
    telemetryRedirect: options.telemetryRedirect,
  };

  const { timing: pollTiming, ...polls } = heldPollClock();

  const server = accountServer(config, db, {
    pollTiming,
    ...(options.fetchClientMetadata && { fetchClientMetadata: options.fetchClientMetadata }),
  });

  handle = options.secureOrigin
    ? (incoming) => server.fetch(new Request(incoming.url.replace(loopback, origin), incoming))
    : server.fetch;

  /** Follows redirects by hand, carrying `jar`'s cookies to this server only. */
  const browse = async (start: string, jar: CookieJar) => {
    let url = start;

    for (let hop = 0; hop < 10; hop++) {
      const headers = new Headers();

      if (url.startsWith(origin)) headers.set("cookie", jar.header());

      const response = await request(url, { redirect: "manual", headers });

      if (url.startsWith(origin)) jar.keep(response);

      const location = response.headers.get("location");

      if (response.status < 300 || response.status >= 400 || location === null) {
        return { response, url };
      }

      url = new URL(location, url).toString();

      if (!url.startsWith(origin) && !url.startsWith(github.url)) return { response, url };
    }

    throw new Error("too many redirects");
  };

  const call = (
    method: string,
    path: string,
    options: {
      token?: string;
      capability?: string;
      body?: object;
      headers?: Record<string, string>;
    } = {}
  ) => {
    const headers = new Headers(options.headers);
    const init: RequestInit = { method, headers };

    if (options.token !== undefined) headers.set("authorization", `Bearer ${options.token}`);

    if (options.capability !== undefined) {
      headers.set("authorization", `Capability ${options.capability}`);
    }

    if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(options.body);
    }

    return request(`${origin}${path}`, init);
  };

  /** Runs the browser half of a Desktop App's sign-in; returns what its loopback receives. */
  const authorize = async (
    user: FakeGitHubUser,
    jar = new CookieJar(),
    verifier = randomToken(),
    redirectUri = LOOPBACK
  ) => {
    github.signInAs(user);
    const start = new URL(`${origin}/sign-in`);
    start.searchParams.set("redirect_uri", redirectUri);
    start.searchParams.set("state", "s1");
    start.searchParams.set("code_challenge", challengeOf(verifier));
    start.searchParams.set("code_challenge_method", "S256");
    const { url } = await browse(start.toString(), jar);
    const back = new URL(url);
    const code = back.searchParams.get("code");

    if (!url.startsWith(redirectUri) || code === null) throw new Error(`sign-in ended at ${url}`);

    return { code, verifier, state: back.searchParams.get("state"), url: back, jar };
  };

  const exchange = (code: string, verifier: string) =>
    call("POST", "/v1/sign-in/token", { body: { code, code_verifier: verifier } });

  /** Signs `user` in the way a Desktop App does; returns the session token it trades its code for. */
  const signIn = async (user: FakeGitHubUser, jar = new CookieJar()) => {
    const authorized = await authorize(user, jar);
    const response = await exchange(authorized.code, authorized.verifier);
    const { token } = await readJson(response, Token);

    return { token, state: authorized.state, url: authorized.url, jar };
  };

  return {
    origin,
    github,
    auth: server.auth,
    /** Long-polls never time out by themselves here. */
    polls,
    db,
    request,
    loopback,
    browse,
    authorize,
    exchange,
    signIn,
    call,
    stop: async () => {
      await http.stop(true);
      await server.dispose();
      await close();
      await github.stop();
      await database.drop();
    },
  };
};

export type Accounts = Awaited<ReturnType<typeof startAccounts>>;
