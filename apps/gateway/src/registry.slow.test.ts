import { expect } from "bun:test";
import { GATEWAY_MAX_HOSTS } from "@polaris/protocol";
import { sql } from "drizzle-orm";
import { Schema } from "effect";
import { postgresSuite } from "@polaris/accounts/src/testing/postgresTests.ts";
import { type FakeIssuer, startFakeIssuer } from "./testing/issuer.ts";
import { type RegistryBody, reserveGateway, type StartedGateway } from "./testing/gateway.ts";

const { afterAll, beforeAll, test } = postgresSuite();

const reserved = reserveGateway();

const RELAY = "ws://127.0.0.1:9/v1";

let issuer: FakeIssuer;

let gw: StartedGateway;

beforeAll(async () => {
  issuer = await startFakeIssuer();
  gw = await reserved.start({ issuer: issuer.origin, relayUrls: [RELAY] });
}, 60_000);

afterAll(async () => {
  await gw.stop();
  await reserved.stop();
  await issuer.stop();
});

const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

const address = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");

const tokenFor = (sub = crypto.randomUUID()) => issuer.registration(reserved.resource, sub);

const body = (name: string, extra: Partial<RegistryBody> = {}): RegistryBody => ({
  name,
  relayAddress: address(),
  noiseKey: key(),
  ...extra,
});

const put = (token: string, hostId: string, payload: RegistryBody) =>
  gw.hostsCall("PUT", `/v1/hosts/${hostId}`, token, payload);

const Answer = Schema.Struct({
  hostId: Schema.String,
  name: Schema.String,
  link: Schema.Struct({ relayAddress: Schema.String, noiseKey: Schema.String }),
  relayUrl: Schema.String,
  resource: Schema.String,
  issuer: Schema.String,
});

const Failure = Schema.Struct({ _tag: Schema.String, message: Schema.String });

const Listed = Schema.Array(Schema.Struct({ hostId: Schema.String }));

const read = async <S extends Schema.ConstraintDecoder<unknown>>(response: Response, schema: S) =>
  Schema.decodeUnknownPromise(schema)(await response.json());

const answer = async (response: Promise<Response>) => read(await response, Answer);

/** The error's tag and message, as the registry answers them. */
const refusal = async (response: Response) => read(response, Failure);

test("registering again answers the same link; rotate makes a new one", async () => {
  const token = await tokenFor();
  const first = await answer(put(token, "h1", body("studio")));

  expect(first).toMatchObject({
    hostId: "h1",
    name: "studio",
    relayUrl: RELAY,
    resource: reserved.resource,
    issuer: issuer.origin,
  });

  const again = await answer(put(token, "h1", body("Studio 2")));
  expect(again.link).toEqual(first.link);
  expect(again.name).toBe("Studio 2");

  const rotated = await answer(put(token, "h1", body("Studio 2", { rotate: true })));
  expect(rotated.link.relayAddress).not.toBe(first.link.relayAddress);
  expect(rotated.link.noiseKey).not.toBe(first.link.noiseKey);
});

test("names are unique per person, case ignored, and free for another person", async () => {
  const token = await tokenFor();
  await put(token, "a", body("studio"));
  const taken = await put(token, "b", body("STUDIO"));

  expect(taken.status).toBe(409);
  expect((await refusal(taken))._tag).toBe("HostNameTaken");
  expect((await put(await tokenFor(), "a", body("studio"))).status).toBe(200);
});

test("a bad field is named, and a relay this gateway doesn't dial is refused", async () => {
  const token = await tokenFor();
  const badName = await put(token, "x", body("-bad"));
  expect((await refusal(badName))._tag).toBe("InvalidHost");

  const badKey = await put(token, "x", { ...body("ok"), noiseKey: "short" });
  expect((await refusal(badKey)).message).toStartWith("noiseKey:");

  const relay = await put(token, "x", body("ok", { relayUrl: "wss://evil.example/v1" }));
  expect(relay.status).toBe(400);
  expect((await refusal(relay))._tag).toBe("RelayNotAllowed");
});

test("a person can register at most GATEWAY_MAX_HOSTS hosts", async () => {
  const token = await tokenFor();

  for (let i = 0; i < GATEWAY_MAX_HOSTS; i++)
    expect((await put(token, `h${i}`, body(`host ${i}`))).status).toBe(200);

  const over = await put(token, "one-more", body("one more"));
  expect(over.status).toBe(409);
  expect((await refusal(over))._tag).toBe("HostLimit");
});

test("parallel registrations can't pass GATEWAY_MAX_HOSTS", async () => {
  const token = await tokenFor();

  const tries = Array.from({ length: GATEWAY_MAX_HOSTS + 3 }, (_, i) =>
    put(token, `p${i}`, body(`parallel ${i}`))
  );

  const statuses = (await Promise.all(tries)).map((response) => response.status);
  expect(statuses.filter((status) => status === 200)).toHaveLength(GATEWAY_MAX_HOSTS);
  expect(statuses.filter((status) => status === 409)).toHaveLength(3);
});

test("GET lists only the person's hosts; DELETE forgets the link and its keys", async () => {
  const sub = crypto.randomUUID();
  const token = await tokenFor(sub);
  await put(token, "mine", body("mine"));
  await put(await tokenFor(), "theirs", body("theirs"));

  const listed = await read(await gw.hostsCall("GET", "/v1/hosts", token), Listed);
  expect(listed.map((h) => h.hostId)).toEqual(["mine"]);

  expect((await gw.hostsCall("DELETE", "/v1/hosts/mine", token)).status).toBe(204);
  expect((await gw.hostsCall("DELETE", "/v1/hosts/never", token)).status).toBe(204);

  const left = await gw.db.execute(
    sql`select count(*)::int as n from host_link where person_id = ${sub}`
  );

  expect(JSON.stringify(left)).toContain('"n":0');
});

test("only a registration token for this gateway is accepted", async () => {
  const sub = crypto.randomUUID();
  const access = await issuer.access(reserved.resource, { sub });
  const otherAudience = await issuer.registration("https://other.example/mcp", sub);

  for (const token of [access, otherAudience, "garbage"])
    expect((await put(token, "h", body("h"))).status).toBe(401);
});
