import { expect, setSystemTime } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  GatewayRegistrationClaims,
  REMOTE_AGENT_SCOPE,
  REMOTE_AGENT_TOKEN_LIFETIME_S,
  REMOTE_AGENT_TOKEN_TYP,
  GATEWAY_REGISTRATION_LIFETIME_S,
  GATEWAY_REGISTRATION_SCOPE,
  RemoteAgentTokenClaims,
} from "@polaris/protocol";
import { eq, isNotNull, lt } from "drizzle-orm";
import { Schema } from "effect";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { oauthClientAssertion, oauthRefreshToken } from "./db/oauth.ts";
import { user as userTable } from "./db/schema.ts";
import { challengeOf } from "./signIn/index.ts";
import type { FakeGitHubUser } from "./testing/fakeGitHub.ts";
import { type Accounts, randomNoiseKey, readJson, startAccounts } from "./testing/harness.ts";
import { postgresSuite } from "./testing/postgresTests.ts";
import {
  CLAUDE_CONNECTOR,
  SDK_CLIENT,
  fakeInternet,
  memoryProvider,
  personBrowser,
  startFakeGateway,
} from "./testing/remoteAgents.ts";

const { afterAll, beforeAll, test } = postgresSuite();

const ada: FakeGitHubUser = {
  id: 501,
  login: "ada",
  name: "Ada",
  emails: [{ email: "ada@example.com", primary: true, verified: true }],
};

const grace: FakeGitHubUser = {
  id: 502,
  login: "grace",
  name: "Grace",
  emails: [{ email: "grace@example.com", primary: true, verified: true }],
};

const OTHER_GATEWAY = "https://mcp.other.example/mcp";

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String),
});

const RemoteAgents = Schema.Array(
  Schema.Struct({
    agentId: Schema.String,
    clientId: Schema.String,
    name: Schema.String,
    resource: Schema.String,
    lastUsedAt: Schema.NullOr(Schema.String),
  })
);

const gateway = startFakeGateway();

const internet = fakeInternet();

let accounts: Accounts;

beforeAll(async () => {
  accounts = await startAccounts({
    mcpResources: [gateway.resource, OTHER_GATEWAY],
    fetchClientMetadata: internet.fetchClientMetadata,
  });
  gateway.trust(accounts.origin, REMOTE_AGENT_SCOPE);
}, 60_000);

afterAll(async () => {
  await accounts.stop();
  await gateway.stop();
});

const verifier = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

const browserFor = (user: FakeGitHubUser) => {
  accounts.github.signInAs(user);

  return personBrowser(accounts.origin, accounts.github.url);
};

/** Claude's authorization request, built by hand as Anthropic documents it. */
const claudeAuthorization = (codeVerifier: string, resource = gateway.resource) => {
  const url = new URL(`${accounts.origin}/api/auth/oauth2/authorize`);

  const query = {
    response_type: "code",
    client_id: CLAUDE_CONNECTOR.client_id,
    redirect_uri: CLAUDE_CONNECTOR.redirect_uris[0],
    code_challenge: challengeOf(codeVerifier),
    code_challenge_method: "S256",
    state: "claude",
    scope: `${REMOTE_AGENT_SCOPE} offline_access`,
    resource,
  };

  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

  return url.toString();
};

const tokenRequest = (form: Record<string, string>) =>
  fetch(`${accounts.origin}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });

const refresh = (refreshToken: string, clientId = CLAUDE_CONNECTOR.client_id) =>
  tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    resource: gateway.resource,
  });

/** Connects Claude for the person `browser` is signed in as; returns its tokens. */
const connectClaude = async (browser: ReturnType<typeof personBrowser>, resource?: string) => {
  const codeVerifier = verifier();
  const back = await browser.authorize(claudeAuthorization(codeVerifier, resource));
  const code = new URL(back.url).searchParams.get("code");

  if (code === null) throw new Error(`authorization ended at ${back.url}`);

  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    code_verifier: codeVerifier,
    client_id: CLAUDE_CONNECTOR.client_id,
    redirect_uri: CLAUDE_CONNECTOR.redirect_uris[0],
    ...(resource === undefined ? { resource: gateway.resource } : { resource }),
  });

  return { ...(await readJson(tokens, TokenResponse)), consentPage: back.consentPage };
};

/** The status the gateway answers an MCP call bearing `accessToken` with. */
const gatewayStatus = async (accessToken: string) => {
  const response = await fetch(gateway.resource, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.0" },
      },
    }),
  });

  return response.status;
};

const signedInToken = async (user: FakeGitHubUser) => (await accounts.signIn(user)).token;

test("an MCP SDK client signs in from the gateway's challenge and gets a token for the gateway only", async () => {
  const sdk = memoryProvider();
  const browser = browserFor(ada);

  const first = new StreamableHTTPClientTransport(new URL(gateway.resource), {
    authProvider: sdk.provider,
  });

  const started = await new Client({ name: "sdk", version: "0.0.0" }).connect(first).then(
    () => "connected",
    (error: Error) => error.constructor.name
  );

  expect(started).toBe("UnauthorizedError");
  const back = await browser.authorize(sdk.state.authorizationUrl ?? "");
  expect(back.consentPage).toContain("Connect Example agent to Polaris?");
  expect(back.consentPage).toContain("agent.example.dev");
  await first.finishAuth(new URL(back.url).searchParams.get("code") ?? "");

  const access = sdk.state.tokens?.access_token ?? "";
  const claims = Schema.decodeUnknownSync(RemoteAgentTokenClaims)(decodeJwt(access));
  expect(decodeProtectedHeader(access).typ).toBe(REMOTE_AGENT_TOKEN_TYP);
  expect(claims).toMatchObject({
    iss: accounts.origin,
    aud: gateway.resource,
    azp: SDK_CLIENT.client_id,
    client_name: SDK_CLIENT.client_name,
  });
  expect(claims.scope.split(" ").toSorted()).toEqual(["agent", "offline_access"]);
  expect(claims.exp - (claims.iat ?? 0)).toBe(REMOTE_AGENT_TOKEN_LIFETIME_S);
  expect(sdk.state.tokens?.refresh_token).toBeString();

  const connected = new Client({ name: "sdk", version: "0.0.0" });
  await connected.connect(
    new StreamableHTTPClientTransport(new URL(gateway.resource), { authProvider: sdk.provider })
  );
  const who = await connected.callTool({ name: "whoami", arguments: {} });
  await connected.close();
  expect(JSON.stringify(who.content)).toContain(SDK_CLIENT.client_id);
});

test("the Account Server publishes RFC 8414 metadata for CIMD clients, at both paths", async () => {
  const root = await (
    await fetch(`${accounts.origin}/.well-known/oauth-authorization-server`)
  ).json();

  const inserted = await (
    await fetch(`${accounts.origin}/.well-known/oauth-authorization-server/api/auth`)
  ).json();

  expect(root).toMatchObject({
    issuer: accounts.origin,
    client_id_metadata_document_supported: true,
    code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"],
  });

  const listed = Schema.decodeUnknownSync(
    Schema.Struct({
      scopes_supported: Schema.Array(Schema.String),
      registration_endpoint: Schema.optionalKey(Schema.String),
    })
  )(root);

  expect(listed.scopes_supported).toContain(REMOTE_AGENT_SCOPE);
  expect(listed.scopes_supported).toContain("offline_access");
  expect(listed.registration_endpoint).toBeUndefined();
  expect(inserted).toEqual(root);
});

test("a token is issued for a second configured gateway, and never for an unknown one", async () => {
  const other = await connectClaude(browserFor(grace), OTHER_GATEWAY);
  expect(decodeJwt(other.access_token).aud).toBe(OTHER_GATEWAY);

  const back = await browserFor(grace).authorize(
    claudeAuthorization(verifier(), "https://evil.example/mcp")
  );

  expect(new URL(back.url).searchParams.get("code")).toBeNull();
});

test("the consent page names the client's real host, the signed-in person and the gateway", async () => {
  const browser = browserFor(grace);
  const landed = await browser.follow(claudeAuthorization(verifier()));
  const page = await landed.response.text();

  expect(new URL(landed.url).pathname).toBe("/oauth/consent");
  expect(page).toContain("Connect Claude to Polaris?");
  expect(page).toContain("From <strong>claude.ai</strong>");
  expect(page).toContain("Signed in as @grace.");
  expect(page).toContain(`<strong>${new URL(gateway.resource).host}</strong> can read`);

  const forged = await browser.submit(
    `/oauth/consent${new URL(landed.url).search}`,
    "action=accept",
    "https://attacker.example"
  );

  expect(forged.response.status).toBe(403);
});

test("the consent page shows nothing of a request that was changed or has expired", async () => {
  const browser = browserFor(grace);
  const landed = new URL((await browser.follow(claudeAuthorization(verifier()))).url);
  expect(landed.pathname).toBe("/oauth/consent");

  const changed = (change: (query: URLSearchParams) => void) => {
    const url = new URL(landed);
    change(url.searchParams);

    return url.toString();
  };

  const links = [
    changed((query) => query.set("scope", REMOTE_AGENT_SCOPE)),
    changed((query) => query.set("resource", OTHER_GATEWAY)),
    changed((query) => query.append("resource", OTHER_GATEWAY)),
    changed((query) => query.delete("sig")),
  ];

  for (const link of links) {
    const { response } = await browser.follow(link);
    const page = await response.text();
    expect(response.status).toBe(400);
    expect(page).toContain("Connect again from the agent.");
    expect(page).not.toContain("Claude");
  }

  // The unchanged link still works until its own expiry passes.
  expect((await browser.follow(landed.toString())).response.status).toBe(200);
  setSystemTime(new Date((Number(landed.searchParams.get("exp")) + 1) * 1000));

  try {
    expect((await browser.follow(landed.toString())).response.status).toBe(400);
  } finally {
    setSystemTime();
  }
});

test("a sign-in link whose signed request was changed says to start again", async () => {
  const signedOut = personBrowser(accounts.origin, accounts.github.url);

  const authorize = await fetch(claudeAuthorization(verifier()), {
    redirect: "manual",
    headers: { accept: "text/html" },
  });

  const link = new URL(authorize.headers.get("location") ?? "", accounts.origin);
  expect(link.pathname).toBe("/oauth/sign-in");
  link.searchParams.set("scope", REMOTE_AGENT_SCOPE);

  const { response } = await signedOut.follow(link.toString());
  expect(response.status).toBe(400);
  expect(await response.text()).toContain("This sign-in link has expired or was changed.");
});

test("no page a browser can open here may be framed", async () => {
  const browser = browserFor(grace);
  const consent = await browser.follow(claudeAuthorization(verifier()));
  expect(new URL(consent.url).pathname).toBe("/oauth/consent");

  const paths = [
    "/sign-in",
    "/sign-in/done",
    "/sign-in/failed",
    "/device",
    "/device?user_code=ABCDEFGH",
    "/oauth/signed-in",
    "/oauth/consent",
    "/remote-agents",
    "/api/auth/error?error=state_mismatch",
  ];

  const opened = await Promise.all(
    paths.map((path) => browser.follow(`${accounts.origin}${path}`))
  );

  for (const { response, url } of [consent, ...opened]) {
    const headers = {
      url,
      type: response.headers.get("content-type"),
      frame: response.headers.get("x-frame-options"),
      framedBy: /frame-ancestors [^;]+/.exec(
        response.headers.get("content-security-policy") ?? ""
      )?.[0],
    };

    expect(headers).toEqual({
      url,
      type: "text/html; charset=utf-8",
      frame: "DENY",
      framedBy: "frame-ancestors 'none'",
    });
  }
});

test("revoking a Remote Agent stops its refresh, and the list shows it by client name until then", async () => {
  const user: FakeGitHubUser = { ...ada, id: 503, login: "revoker" };
  const tokens = await connectClaude(browserFor(user));
  expect(await gatewayStatus(tokens.access_token)).toBe(200);
  const session = await signedInToken(user);

  const listed = await readJson(
    await accounts.call("GET", "/v1/remote-agents", { token: session }),
    RemoteAgents
  );

  expect(listed).toEqual([
    expect.objectContaining({
      clientId: CLAUDE_CONNECTOR.client_id,
      name: "Claude",
      resource: gateway.resource,
    }),
  ]);
  expect(listed[0]?.lastUsedAt).toBeString();

  const [agent] = listed;
  const someoneElse = await signedInToken({ ...grace, id: 504, login: "someone" });

  const theirs = await accounts.call("DELETE", `/v1/remote-agents/${agent?.agentId}`, {
    token: someoneElse,
  });

  expect(theirs.status).toBe(404);
  expect((await refresh(tokens.refresh_token ?? "")).status).toBe(200);

  const revoked = await accounts.call("DELETE", `/v1/remote-agents/${agent?.agentId}`, {
    token: session,
  });

  expect(revoked.status).toBe(204);

  const after = await refresh(tokens.refresh_token ?? "");
  expect(after.status).toBe(400);
  expect(await after.json()).toMatchObject({ error: "invalid_grant" });
  expect(
    await (await accounts.call("GET", "/v1/remote-agents", { token: session })).json()
  ).toEqual([]);
  expect(
    (await accounts.call("DELETE", `/v1/remote-agents/${agent?.agentId}`, { token: session }))
      .status
  ).toBe(404);
});

test("connecting again after a revoke asks for consent again", async () => {
  const user: FakeGitHubUser = { ...ada, id: 505, login: "returner" };
  const browser = browserFor(user);
  await connectClaude(browser);
  const again = await connectClaude(browser);
  expect(again.consentPage).toBeNull();

  const session = await signedInToken(user);

  const [agent] = await readJson(
    await accounts.call("GET", "/v1/remote-agents", { token: session }),
    RemoteAgents
  );

  await accounts.call("DELETE", `/v1/remote-agents/${agent?.agentId}`, { token: session });
  expect((await connectClaude(browser)).consentPage).toContain("Connect Claude to Polaris?");
});

test("the remote agents page lists agents and disconnects one", async () => {
  const user: FakeGitHubUser = { ...ada, id: 506, login: "pager" };
  const browser = browserFor(user);
  const tokens = await connectClaude(browser);

  const page = await browser.follow(`${accounts.origin}/remote-agents`);
  const text = await page.response.text();
  expect(text).toContain("<strong>Claude</strong>");
  const agentId = /name="agent" value="([^"]+)"/.exec(text)?.[1] ?? "";

  expect(
    (await browser.submit("/remote-agents", `agent=${agentId}`, "https://x.example")).response
      .status
  ).toBe(403);
  const after = await browser.submit("/remote-agents", `agent=${agentId}`);
  expect(await after.response.text()).toContain("No remote agents are connected.");
  expect((await refresh(tokens.refresh_token ?? "")).status).toBe(400);
});

test("signing out everywhere removes the person's Remote Agents", async () => {
  const user: FakeGitHubUser = { ...ada, id: 507, login: "leaver" };
  const browser = browserFor(user);
  const tokens = await connectClaude(browser);

  const out = await fetch(`${accounts.origin}/api/auth/revoke-sessions`, {
    method: "POST",
    headers: {
      cookie: browser.jar.header(),
      origin: accounts.origin,
      "content-type": "application/json",
    },
    body: "{}",
  });

  expect(out.status).toBe(200);
  expect((await refresh(tokens.refresh_token ?? "")).status).toBe(400);
});

test("signing out removes an agent whose refresh token expired and was swept", async () => {
  const { db } = accounts;
  const user: FakeGitHubUser = { ...ada, id: 511, login: "idler" };
  const browser = browserFor(user);
  const tokens = await connectClaude(browser);
  await refresh(tokens.refresh_token ?? "");

  const mine = eq(
    oauthRefreshToken.userId,
    db.select({ id: userTable.id }).from(userTable).where(eq(userTable.login, "idler"))
  );

  // The agent then sits idle for its refresh token's 30 days.
  await db
    .update(oauthRefreshToken)
    .set({ expiresAt: hoursFromNow(-2) })
    .where(mine);
  await connectClaude(browserFor({ ...grace, id: 512, login: "passer-by" }));
  // Of the spent token's row and its successor's, the sweep leaves the one sign-out needs.
  expect(await db.$count(oauthRefreshToken, mine)).toBe(1);

  const out = await fetch(`${accounts.origin}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      cookie: browser.jar.header(),
      origin: accounts.origin,
      "content-type": "application/json",
    },
    body: "{}",
  });

  expect(out.status).toBe(200);
  expect(await db.$count(oauthRefreshToken, mine)).toBe(0);
  expect((await connectClaude(browserFor(user))).consentPage).toContain(
    "Connect Claude to Polaris?"
  );
});

test("a registration token is for one configured gateway, and no gateway admits it", async () => {
  const session = await signedInToken({ ...grace, id: 508, login: "registrar" });

  const response = await accounts.call("POST", "/v1/remote-agents/registration", {
    token: session,
    body: { resource: gateway.resource },
  });

  const { jwt } = await readJson(response, Schema.Struct({ jwt: Schema.String }));
  const claims = Schema.decodeUnknownSync(GatewayRegistrationClaims)(decodeJwt(jwt));

  expect(decodeProtectedHeader(jwt).typ).toBe("polaris-registration+jwt");
  expect(claims).toMatchObject({
    iss: accounts.origin,
    aud: gateway.resource,
    scope: GATEWAY_REGISTRATION_SCOPE,
  });
  expect(claims.exp - (claims.iat ?? 0)).toBe(GATEWAY_REGISTRATION_LIFETIME_S);
  // A genuine token for this gateway, short of the agent scope.
  expect(await gatewayStatus(jwt)).toBe(403);

  const unknown = await accounts.call("POST", "/v1/remote-agents/registration", {
    token: session,
    body: { resource: "https://mcp.evil.example/mcp" },
  });

  expect(unknown.status).toBe(400);
  expect(await unknown.text()).toContain('"_tag":"InvalidResource"');
});

test("a statement is never accepted as a gateway token", async () => {
  const session = await signedInToken({ ...grace, id: 509, login: "stater" });

  const { jwt } = await readJson(
    await accounts.call("POST", "/v1/statements", {
      token: session,
      body: { noiseKey: randomNoiseKey() },
    }),
    Schema.Struct({ jwt: Schema.String })
  );

  expect(await gatewayStatus(jwt)).toBe(401);
});

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000);

test("issuing a token clears long-expired rows a batch at a time and keeps every row still in use", async () => {
  const { db } = accounts;
  const first = await connectClaude(browserFor({ ...ada, id: 510, login: "sweeper" }));

  const seed = (prefix: string, count: number, hours: number) =>
    db.insert(oauthClientAssertion).values(
      Array.from({ length: count }, (_, n) => ({
        id: `${prefix}-${n}`,
        expiresAt: hoursFromNow(hours),
      }))
    );

  await seed("old", 150, -2);
  await seed("just-expired", 1, -0.5);
  await seed("live", 1, 1);

  const second = await readJson(await refresh(first.refresh_token ?? ""), TokenResponse);
  expect(await db.$count(oauthClientAssertion)).toBe(52);

  // The spent token's row, once its own 30 days are over, goes; its successor doesn't.
  await db
    .update(oauthRefreshToken)
    .set({ expiresAt: hoursFromNow(-2) })
    .where(isNotNull(oauthRefreshToken.rotatedAt));
  const third = await readJson(await refresh(second.refresh_token ?? ""), TokenResponse);

  const left = await db.select({ id: oauthClientAssertion.id }).from(oauthClientAssertion);
  expect(left.map((row) => row.id).toSorted()).toEqual(["just-expired-0", "live-0"]);
  const expired = lt(oauthRefreshToken.expiresAt, new Date());
  expect(await db.$count(oauthRefreshToken, expired)).toBe(0);

  // An unexpired spent token still gives its thief away: replaying it ends the whole family.
  await db
    .update(oauthRefreshToken)
    .set({ rotationReplayExpiresAt: hoursFromNow(-1) })
    .where(isNotNull(oauthRefreshToken.rotatedAt));
  expect((await refresh(second.refresh_token ?? "")).status).toBe(400);
  expect((await refresh(third.refresh_token ?? "")).status).toBe(400);
});
