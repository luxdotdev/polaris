import { afterAll, beforeAll, expect, test } from "bun:test";
import { PersonId } from "@polaris/protocol";
import { type FakeIssuer, type JwtClaims, startFakeIssuer } from "../shares/issuer.testing.ts";
import { type Pinned, TOKEN_JWKS_REFETCH_MS, tokenAdmission } from "./admission.ts";

let issuer: FakeIssuer;

let pinned: Pinned;

const RESOURCE = "https://mcp.example.test/mcp";

const CLIENT = "https://claude.test/oauth/client.json";

beforeAll(async () => {
  issuer = await startFakeIssuer();
  pinned = {
    account: { issuer: issuer.issuer, personId: PersonId.make("p1") },
    resource: RESOURCE,
  };
});

afterAll(() => issuer.stop());

const seconds = () => Math.floor(Date.now() / 1000);

/** An honest access token for `p1` with `changes` on top. */
const token = (
  changes: JwtClaims = {},
  header: { readonly typ?: string; readonly forged?: boolean } = {}
) =>
  issuer.jwt(
    {
      iss: issuer.issuer,
      aud: RESOURCE,
      sub: "p1",
      azp: CLIENT,
      client_name: "Claude",
      scope: "openid agent",
      iat: seconds(),
      exp: seconds() + 900,
      ...changes,
    },
    { typ: header.typ ?? "at+jwt", forged: header.forged === true }
  );

test("a token the pinned issuer signed for the pinned person admits its client as the Remote Agent", async () => {
  const admitted = await tokenAdmission({ fetch: issuer.fetch }).admit(pinned, await token());

  expect(admitted).toMatchObject({ clientId: CLIENT, name: "Claude" });
});

test("without a client name the agent is named by its client id's host", async () => {
  const admitted = await tokenAdmission({ fetch: issuer.fetch }).admit(
    pinned,
    await token({ client_name: undefined })
  );

  expect(admitted).toMatchObject({ clientId: CLIENT, name: "claude.test" });
});

test.each([
  ["another person", { sub: "p2" }, {}, "person"],
  ["another issuer", { iss: "https://evil.test" }, {}, "issuer"],
  ["another resource", { aud: ["https://other.test/mcp"] }, {}, "audience"],
  ["no agent scope", { scope: "openid hosts" }, {}, "scope"],
  ["an expired token", { exp: seconds() - 120 }, {}, "expired"],
  ["a token not valid yet", { nbf: seconds() + 600 }, {}, "expired"],
  ["a key outside the JWKS", {}, { forged: true }, "signature"],
  [
    "a registration token",
    { azp: undefined, scope: "hosts" },
    { typ: "polaris-registration+jwt" },
    "malformed",
  ],
] as const)("%s is refused (%s)", async (_, changes, header, reason) => {
  const admitted = await tokenAdmission({ fetch: issuer.fetch }).admit(
    pinned,
    await token(changes, header)
  );

  expect(admitted).toBe(reason);
});

test("an aud list holding the resource is admitted", async () => {
  const admitted = await tokenAdmission({ fetch: issuer.fetch }).admit(
    pinned,
    await token({ aud: ["https://other.test", RESOURCE] })
  );

  expect(admitted).toMatchObject({ clientId: CLIENT });
});

test("a remembered token is still checked against what is pinned and the clock on each request", async () => {
  let now = Date.now();
  const admission = tokenAdmission({ fetch: issuer.fetch, now: () => now });
  const jwt = await token({ exp: seconds() + 60 });

  expect(await admission.admit(pinned, jwt)).toMatchObject({ clientId: CLIENT });

  const repinned = { ...pinned, account: { ...pinned.account, personId: PersonId.make("p2") } };

  expect(await admission.admit(repinned, jwt)).toBe("person");
  now += 120_000;
  expect(await admission.admit(pinned, jwt)).toBe("expired");
});

test("an unknown kid refetches the JWKS at most once a minute", async () => {
  let now = Date.now();
  const admission = tokenAdmission({ fetch: issuer.fetch, now: () => now });

  expect(await admission.admit(pinned, await token())).toMatchObject({ clientId: CLIENT });
  await issuer.rotate();
  const before = issuer.jwksFetches();

  expect(await admission.admit(pinned, await token())).toBe("signature");
  expect(await admission.admit(pinned, await token())).toBe("signature");
  now += TOKEN_JWKS_REFETCH_MS;

  expect(await admission.admit(pinned, await token())).toMatchObject({ clientId: CLIENT });
  expect(issuer.jwksFetches() - before).toBe(1);
});

test("an issuer that can't be reached, with no keys cached, refuses as issuer-unreachable", async () => {
  const admission = tokenAdmission({ fetch: issuer.fetch });
  const jwt = await token();
  issuer.down = true;

  try {
    expect(await admission.admit(pinned, jwt)).toBe("issuer-unreachable");
    expect(await admission.prime(issuer.issuer)).toBe(false);
  } finally {
    issuer.down = false;
  }
});
