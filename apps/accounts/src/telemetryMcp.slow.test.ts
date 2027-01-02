import { expect, setSystemTime } from "bun:test";
import { REMOTE_AGENT_SCOPE, TELEMETRY_SCOPE } from "@polaris/protocol";
import { eq } from "drizzle-orm";
import { Schema } from "effect";
import { decodeJwt } from "jose";
import { oauthClient, oauthClientResource, oauthResource } from "./db/oauth.ts";
import { challengeOf } from "./signIn/index.ts";
import type { FakeGitHubUser } from "./testing/fakeGitHub.ts";
import { type Accounts, readJson, startAccounts } from "./testing/harness.ts";
import { postgresSuite } from "./testing/postgresTests.ts";
import {
  CLAUDE_CONNECTOR,
  fakeInternet,
  personBrowser,
  startFakeGateway,
} from "./testing/remoteAgents.ts";

const { afterAll, beforeAll, test } = postgresSuite();

const TELEMETRY = "https://site.example/api/telemetry/mcp";

const CLIENT = CLAUDE_CONNECTOR.client_id;

const gateway = startFakeGateway();

let accounts: Accounts;

beforeAll(async () => {
  accounts = await startAccounts({
    mcpResources: [gateway.resource],
    telemetryMcpResource: TELEMETRY,
    fetchClientMetadata: fakeInternet().fetchClientMetadata,
    // A gateway seeded before resources had scope limits.
    prepare: async (db) => {
      await db
        .insert(oauthResource)
        .values({ id: "old", identifier: gateway.resource, name: gateway.resource });
    },
  });
  gateway.trust(accounts.origin, REMOTE_AGENT_SCOPE);
}, 60_000);

afterAll(async () => {
  await accounts.stop();
  await gateway.stop();
});

const person = (id: number, login: string): FakeGitHubUser => ({
  id,
  login,
  name: login,
  emails: [{ email: `${login}@example.com`, primary: true, verified: true }],
});

const browserFor = (user: FakeGitHubUser) => {
  accounts.github.signInAs(user);

  return personBrowser(accounts.origin, accounts.github.url);
};

const Tokens = Schema.Struct({ access_token: Schema.String, refresh_token: Schema.String });

const authorization = (verifier: string, scope: string, resources: ReadonlyArray<string>) => {
  const url = new URL(`${accounts.origin}/api/auth/oauth2/authorize`);

  const query: Array<[string, string]> = [
    ["response_type", "code"],
    ["client_id", CLIENT],
    ["redirect_uri", CLAUDE_CONNECTOR.redirect_uris[0]],
    ["code_challenge", challengeOf(verifier)],
    ["code_challenge_method", "S256"],
    ["state", "s"],
    ["scope", `${scope} offline_access`],
    ...resources.map((resource): [string, string] => ["resource", resource]),
  ];

  url.search = new URLSearchParams(query).toString();

  return url.toString();
};

const token = (form: Record<string, string>) =>
  fetch(`${accounts.origin}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT, ...form }),
  });

const connect = async (
  browser: ReturnType<typeof personBrowser>,
  scope: string,
  resource: string
) => {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const back = await browser.authorize(authorization(verifier, scope, [resource]));
  const code = new URL(back.url).searchParams.get("code");

  if (code === null) throw new Error(`authorization ended at ${back.url}`);

  const response = await token({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: CLAUDE_CONNECTOR.redirect_uris[0],
    resource,
  });

  return { ...(await readJson(response, Tokens)), consentPage: back.consentPage ?? "" };
};

const scopesOf = (accessToken: string) => {
  const { scope } = decodeJwt<{ scope: string }>(accessToken);

  return scope.split(" ").toSorted();
};

const gatewayStatus = async (accessToken: string) => {
  const response = await fetch(gateway.resource, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: "{}",
  });

  return response.status;
};

test("a telemetry token is for the telemetry endpoint only, after a page that says what it reads", async () => {
  const tokens = await connect(browserFor(person(601, "reader")), TELEMETRY_SCOPE, TELEMETRY);

  expect(tokens.consentPage).toContain("It can read Polaris's Product Telemetry dashboards");
  expect(tokens.consentPage).not.toContain("start and follow agent sessions");
  expect(decodeJwt(tokens.access_token).aud).toBe(TELEMETRY);
  expect(scopesOf(tokens.access_token)).toEqual(["offline_access", TELEMETRY_SCOPE]);
  expect(await gatewayStatus(tokens.access_token)).toBe(401);
});

test("each resource grants only its own scope, one seeded before the limits included", async () => {
  const both = `${REMOTE_AGENT_SCOPE} ${TELEMETRY_SCOPE}`;
  const browser = browserFor(person(602, "greedy"));
  const agent = await connect(browser, both, gateway.resource);
  const telemetry = await connect(browser, both, TELEMETRY);

  expect(scopesOf(agent.access_token)).toEqual([REMOTE_AGENT_SCOPE, "offline_access"]);
  expect(scopesOf(telemetry.access_token)).toEqual(["offline_access", TELEMETRY_SCOPE]);
});

test("a client registered before the telemetry endpoint existed can connect once its metadata is fetched again", async () => {
  const { db } = accounts;
  const browser = browserFor(person(603, "early"));
  const agent = await connect(browser, REMOTE_AGENT_SCOPE, gateway.resource);

  await db.delete(oauthClientResource).where(eq(oauthClientResource.resourceId, TELEMETRY));
  await db
    .update(oauthClient)
    .set({ scopes: [REMOTE_AGENT_SCOPE, "offline_access"] })
    .where(eq(oauthClient.clientId, CLIENT));

  // The server keeps fetched metadata in memory: past its max-age here, or after any restart.
  setSystemTime(new Date(Date.now() + 10 * 60_000));

  try {
    const telemetry = await connect(browser, TELEMETRY_SCOPE, TELEMETRY);
    expect(scopesOf(telemetry.access_token)).toContain(TELEMETRY_SCOPE);
  } finally {
    setSystemTime();
  }

  const renewed = await token({
    grant_type: "refresh_token",
    refresh_token: agent.refresh_token,
    resource: gateway.resource,
  });

  expect(renewed.status).toBe(200);
  expect(scopesOf((await readJson(renewed, Tokens)).access_token)).toContain(REMOTE_AGENT_SCOPE);
});

test("one request can't ask for agent sessions and telemetry together", async () => {
  const browser = browserFor(person(604, "mixer"));

  const landed = await browser.follow(
    authorization("v".repeat(43), `${REMOTE_AGENT_SCOPE} ${TELEMETRY_SCOPE}`, [
      TELEMETRY,
      gateway.resource,
    ])
  );

  expect(await landed.response.text()).not.toContain('<button name="action" value="accept">');

  const posted = await browser.submit(
    new URL(landed.url).pathname + new URL(landed.url).search,
    "action=accept"
  );

  expect(new URL(posted.url).searchParams.get("code")).toBeNull();
});

test("an authorization that names no resource gets no code, even for a client already let in", async () => {
  const browser = browserFor(person(606, "vague"));
  const both = `${REMOTE_AGENT_SCOPE} ${TELEMETRY_SCOPE}`;
  await connect(browser, both, TELEMETRY);

  for (const resources of [[], [""]]) {
    const landed = await browser.follow(authorization("v".repeat(43), both, resources));

    expect(landed.response.status).toBe(400);
    expect(await landed.response.json()).toMatchObject({ error: "invalid_target" });
  }

  const form = new URL(authorization("v".repeat(43), both, [])).searchParams;

  // A resource in the URL of a POST isn't the one the server would bind.
  const posted = await browser.submit(
    `/api/auth/oauth2/authorize?resource=${encodeURIComponent(TELEMETRY)}`,
    form.toString()
  );

  expect(posted.response.status).toBe(400);
});

test("a Host can't get a registration token for the telemetry endpoint", async () => {
  const session = await accounts.signIn(person(605, "host-owner"));

  const response = await accounts.call("POST", "/v1/remote-agents/registration", {
    token: session.token,
    body: { resource: TELEMETRY },
  });

  expect(response.status).toBe(400);
});
