import { expect, test } from "bun:test";
import { ProfileId, profileSigningBytes, sign } from "@polaris/telemetry";
import { Schema } from "effect";
import { profilesRoute, type Presign } from "./profiles";
import { r2Presign } from "./r2";
import { corrupt, fakeStore, identity, IP, NOW, registration, request } from "./test-fixtures";

const upload = {
  identity: registration,
  profileId: ProfileId.make("a".repeat(32)),
  byteLength: 765_432,
  sha256Hex: "f".repeat(64),
  expiresAtUnixSeconds: Math.floor(NOW / 1_000) + 50,
};

const bytes = new TextEncoder().encode(
  JSON.stringify([
    "polaris.telemetry.profile.v1",
    identity.installationId,
    upload.profileId,
    upload.byteLength,
    upload.sha256Hex,
    upload.expiresAtUnixSeconds,
  ])
);

const signed = { ...upload, signatures: await sign(bytes, identity) };

function setup(registered = true, admit = async () => true, now = () => NOW) {
  const { store, keys } = fakeStore();
  const called: Array<Parameters<Presign>[0]> = [];
  const url = "https://r2.example.test/opaque";

  const presign: Presign = async (put) => {
    called.push(put);

    return { url, headers: { "content-type": "application/gzip" } };
  };

  if (registered) keys.set(registration.installationId, registration.publicKeys);

  return { post: profilesRoute({ admit, store, presign, now }), called, url, keys };
}

test("a correctly signed CPU Profile request receives a private PUT URL", async () => {
  const { post, called, url } = setup();
  const response = await post(request(signed));

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ url, headers: { "content-type": "application/gzip" } });
  expect(called).toEqual([
    {
      id: signed.profileId,
      installationId: identity.installationId,
      byteLength: 765_432,
      sha256Hex: "f".repeat(64),
      expiresAtUnixSeconds: signed.expiresAtUnixSeconds,
    },
  ]);
  expect(JSON.stringify(called)).not.toContain(IP);
});

test.each([
  [{ ...signed, byteLength: 16 * 1024 * 1024 + 1 }, 413, "profile_too_large"],
  [{ ...signed, byteLength: 0 }, 400, "invalid_body"],
  [{ ...signed, contentType: "text/plain" }, 400, "invalid_body"],
  [{ ...signed, expiresAtUnixSeconds: Math.floor(NOW / 1_000) }, 422, "invalid_profile_expiry"],
  [
    { ...signed, expiresAtUnixSeconds: Math.floor(NOW / 1_000) + 121 },
    422,
    "invalid_profile_expiry",
  ],
  [{ ...signed, sha256Hex: "3".repeat(64) }, 401, "bad_signature"],
  [{ ...signed, sha256Hex: "not-a-checksum" }, 400, "invalid_body"],
  [{ ...signed, byteLength: 765_433 }, 401, "bad_signature"],
  [{ ...signed, profileId: "b".repeat(32) }, 401, "bad_signature"],
  [{ ...signed, expiresAtUnixSeconds: signed.expiresAtUnixSeconds + 1 }, 401, "bad_signature"],
  [
    {
      ...signed,
      signatures: { ...signed.signatures, ed25519: corrupt(signed.signatures.ed25519) },
    },
    401,
    "bad_signature",
  ],
  [
    {
      ...signed,
      signatures: { ...signed.signatures, mlDsa44: corrupt(signed.signatures.mlDsa44) },
    },
    401,
    "bad_signature",
  ],
] as const)("does not presign a rejected Profile (%#)", async (body, status, code) => {
  const { post, called } = setup();
  const response = await post(request(body));

  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
  expect(called).toHaveLength(0);
});

test("one Profile per UTC day, retries reuse its key, and its URL does not cross midnight", async () => {
  const midnight = Date.parse("2026-12-10T00:00:00Z");
  let time = midnight - 10_000;

  const { post, called } = setup(
    true,
    async () => true,
    () => time
  );

  const first = { ...upload, expiresAtUnixSeconds: midnight / 1_000 + 90 };
  const next = { ...first, profileId: ProfileId.make("b".repeat(32)) };
  const one = { ...first, signatures: await sign(profileSigningBytes(first), identity) };
  const two = { ...next, signatures: await sign(profileSigningBytes(next), identity) };

  expect((await post(request(one))).status).toBe(200);
  expect((await post(request(one))).status).toBe(200);
  const limited = await post(request(two));

  expect(limited.status).toBe(409);
  expect(await limited.json()).toMatchObject({ code: "profile_daily_limit" });
  expect(called.map((put) => put.expiresAtUnixSeconds)).toEqual([
    midnight / 1_000 - 1,
    midnight / 1_000 - 1,
  ]);
  time = midnight;

  expect((await post(request(two))).status).toBe(200);
  expect(called.map((put) => put.id)).toEqual([one.profileId, one.profileId, two.profileId]);
});

test("at 23:59:59 UTC a real signed PUT must wait, without consuming either day’s slot", async () => {
  const midnight = Date.parse("2026-12-10T00:00:00Z");
  let time = midnight - 2_000;
  const now = () => time;
  const { store, keys } = fakeStore();

  keys.set(registration.installationId, registration.publicKeys);

  const presign = r2Presign({
    accountId: "c".repeat(32),
    bucket: "telemetry-profiles",
    accessKeyId: "test-key",
    secretAccessKey: "test-secret",
  });

  const admit = async () => true;
  const post = profilesRoute({ admit, store, presign, now });
  const first = { ...upload, expiresAtUnixSeconds: midnight / 1_000 + 90 };
  const one = { ...first, signatures: await sign(profileSigningBytes(first), identity) };
  const next = { ...first, profileId: ProfileId.make("b".repeat(32)) };
  const two = { ...next, signatures: await sign(profileSigningBytes(next), identity) };
  const urlOf = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }));
  const before = await post(request(one));

  expect(before.status).toBe(200);
  expect(new URL(urlOf(await before.json()).url).searchParams.get("X-Amz-Expires")).toBe("1");
  time = midnight - 1_000;
  const ending = await post(request(two));

  expect(ending.status).toBe(429);
  expect(ending.headers.get("retry-after")).toBe("1");
  expect(await ending.json()).toMatchObject({ code: "profile_day_ending" });

  time = midnight;
  const after = await post(request(two));

  expect(after.status).toBe(200);
  expect(new URL(urlOf(await after.json()).url).searchParams.get("X-Amz-Expires")).toBe("90");

  const fresh = fakeStore();
  fresh.keys.set(registration.installationId, registration.publicKeys);
  const freshPost = profilesRoute({ admit, store: fresh.store, now, presign });
  time = midnight - 1_000;
  expect((await freshPost(request(one))).status).toBe(429);
  expect(
    await fresh.store.claimProfileDay({
      installationId: identity.installationId,
      receivedAt: time,
      registeredAt: NOW - 8 * 86_400_000,
      expiresAt: midnight,
      digest: "another",
    })
  ).toBe("allowed");
});

test("a CPU Profile needs seven full days of registration age", async () => {
  let time = NOW - 7 * 86_400_000;
  const now = () => time;
  const { store } = fakeStore(now);
  const { installationId, publicKeys } = registration;

  const post = profilesRoute({
    store,
    now,
    admit: async () => true,
    presign: async () => ({ url: "https://r2.test", headers: {} }),
  });

  expect(
    await store.register(installationId, publicKeys, new Headers(), registration.pow.difficultyBits)
  ).toBe("new");
  time = NOW - 1;
  const early = await post(request(signed));

  expect(early.status).toBe(403);
  expect(await early.json()).toMatchObject({ code: "profile_registration_too_recent" });
  time = NOW;
  expect((await post(request(signed))).status).toBe(200);
});

test("only registered and admitted installations receive URLs", async () => {
  const unregistered = setup(false);
  const limited = setup(true, async () => false);

  expect((await unregistered.post(request(signed))).status).toBe(401);
  expect((await limited.post(request(signed))).status).toBe(429);
  expect([...unregistered.called, ...limited.called]).toHaveLength(0);
});
