import { expect, jest, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  PersonId,
  WEB_APP_INIT_MAX_BYTES,
  WEB_APP_PASSKEY_MAX_AGE_S,
  WEB_APP_STATEMENT_CLOCK_SKEW_S,
  WEB_APP_STATEMENT_LIFETIME_S,
  WEB_APP_STATEMENT_TYP,
  WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import type { Schema } from "effect";
import {
  type Fetch,
  JWKS_MAX_BYTES,
  JWKS_OUTAGE_GRACE_MS,
  JWKS_REFETCH_MS,
} from "../../shares/jwks.ts";
import { StatementVerifier } from "./statement.ts";

const issuer = "https://accounts.test";

const person = PersonId.make("alice");

const noiseKey = Buffer.alloc(32, 1).toString("base64url");

const address = RelayAddress.make(Buffer.alloc(16, 2).toString("base64url"));

const now = 1_800_000_000;

const clock = () => now * 1000;

const cnf = { noiseKey, relayAddress: address };

const claims = {
  iss: issuer,
  aud: issuer,
  sub: person,
  iat: now,
  exp: now + WEB_APP_STATEMENT_LIFETIME_S,
  auth_time: now - 60,
  amr: ["passkey"],
  cnf,
  deviceName: "Chrome on macOS",
};

type JwtFields = Readonly<Record<string, Schema.Json | undefined>>;

const encode = (value: JwtFields) => Buffer.from(JSON.stringify(value)).toString("base64url");

const signer = (kid: string) => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { x } = publicKey.export({ format: "jwk" });

  if (!x) throw new Error("expected an Ed25519 public key");
  const jwk = { kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" };

  const jwt = (payload: JwtFields = {}, header: JwtFields = {}) => {
    const head = encode({ alg: "EdDSA", typ: WEB_APP_STATEMENT_TYP, kid, ...header });
    const signed = `${head}.${encode({ ...claims, ...payload })}`;

    return `${signed}.${sign(null, Buffer.from(signed), privateKey).toString("base64url")}`;
  };

  return { jwk, jwt };
};

const first = signer("a");

const second = signer("b");

const jwks = (key = first.jwk, maxAge = 900) =>
  Response.json({ keys: [key] }, { headers: { "cache-control": `public, max-age=${maxAge}` } });

const check = (verifier: StatementVerifier, statement = first.jwt()) =>
  verifier.verify(statement, person, noiseKey, address);

const refused = (
  verifier: StatementVerifier,
  statement: string,
  reason: WebAppStatementRejected["reason"]
) => {
  const result = check(verifier, statement);
  expect(result).toBeInstanceOf(WebAppStatementRejected);
  expect(result).toMatchObject({ reason });
};

const primed = async (request: Fetch = async () => jwks(), time = clock) => {
  const verifier = new StatementVerifier(issuer, request, time);
  await verifier.prime();

  return verifier;
};

test("the pinned issuer's signature admits this person, Noise key and relay address synchronously", async () => {
  const requests: Array<[string, RequestInit["redirect"]]> = [];

  const verifier = await primed(async (url, init) => {
    requests.push([url, init?.redirect]);

    return jwks();
  });

  expect(check(verifier)).toEqual(new WebAppStatementClaims(claims));
  const edge = now + WEB_APP_STATEMENT_CLOCK_SKEW_S;
  expect(
    check(verifier, first.jwt({ iat: edge, nbf: edge, auth_time: edge, amr: ["other", "passkey"] }))
  ).toBeInstanceOf(WebAppStatementClaims);
  expect(check(verifier, first.jwt({ auth_time: now - WEB_APP_PASSKEY_MAX_AGE_S }))).toBeInstanceOf(
    WebAppStatementClaims
  );
  expect(requests).toEqual([[`${issuer}/api/auth/jwks`, "error"]]);
});

const invalidClaims: ReadonlyArray<
  readonly [string, JwtFields, WebAppStatementRejected["reason"]]
> = [
  ["another issuer", { iss: "https://other.test" }, "issuer"],
  ["another audience", { aud: "https://other.test" }, "type"],
  ["no audience", { aud: undefined }, "malformed"],
  ["another person", { sub: "bob" }, "person"],
  [
    "another Noise key",
    { cnf: { ...cnf, noiseKey: Buffer.alloc(32, 3).toString("base64url") } },
    "device",
  ],
  ["another relay address", { cnf: { ...cnf, relayAddress: "A".repeat(22) } }, "address"],
  ["a Teammate's confirmation", { cnf: { noiseKey } }, "malformed"],
  ["no device name", { deviceName: "" }, "malformed"],
  ["a long device name", { deviceName: "a".repeat(101) }, "malformed"],
  ["no passkey", { amr: ["github"] }, "passkey"],
  ["no ceremony time", { auth_time: undefined }, "malformed"],
  ["an old passkey ceremony", { auth_time: now - WEB_APP_PASSKEY_MAX_AGE_S - 1 }, "passkey-stale"],
  ["a future ceremony", { auth_time: now + WEB_APP_STATEMENT_CLOCK_SKEW_S + 1 }, "passkey-stale"],
  ["a future iat", { iat: now + WEB_APP_STATEMENT_CLOCK_SKEW_S + 1 }, "expired"],
  ["a future nbf", { nbf: now + WEB_APP_STATEMENT_CLOCK_SKEW_S + 1 }, "expired"],
  ["an empty validity interval", { iat: now + 1, exp: now + 1 }, "expired"],
  ["nbf after expiry", { nbf: now + 3, exp: now + 2 }, "expired"],
  ["too long a lifetime", { iat: now - 1 }, "expired"],
  ["a fractional expiry", { exp: now + 1.5 }, "malformed"],
  ["no issuance time", { iat: undefined }, "malformed"],
];

test.each(invalidClaims)(
  "even a correctly signed statement with %s is refused",
  async (_, payload, reason) => {
    refused(await primed(), first.jwt(payload), reason);
  }
);

test("expiry has no revocation grace, even at the exact millisecond", async () => {
  let at = (now + 1) * 1000 - 1;
  const verifier = await primed(undefined, () => at);
  const jwt = first.jwt({ exp: now + 1 });
  expect(check(verifier, jwt)).toBeInstanceOf(WebAppStatementClaims);
  at++;
  refused(verifier, jwt, "expired");
  at++;
  refused(verifier, jwt, "expired");
});

const invalidHeaders: ReadonlyArray<
  readonly [string, JwtFields, WebAppStatementRejected["reason"]]
> = [
  ["a Teammate's statement", { typ: undefined }, "type"],
  ["an access token", { typ: "at+jwt" }, "type"],
  ["an unsigned JWT", { alg: "none" }, "malformed"],
  ["a symmetric algorithm", { alg: "HS256" }, "malformed"],
  ["an unsupported critical extension", { crit: ["unknown"] }, "malformed"],
  ["a missing key id", { kid: undefined }, "malformed"],
  ["an empty key id", { kid: "" }, "malformed"],
];

test.each(invalidHeaders)("the protected header rules out %s", async (_, header, reason) => {
  refused(await primed(), first.jwt({}, header), reason);
});

test("a substituted payload, forged signature or different published key cannot vouch for this kid", async () => {
  const verifier = await primed(async () => Response.json({ keys: [first.jwk, second.jwk] }));
  const [head, , signature] = first.jwt().split(".");
  refused(
    verifier,
    `${head}.${encode({ ...claims, deviceName: "other" })}.${signature}`,
    "signature"
  );
  refused(verifier, signer("a").jwt(), "signature");
  refused(verifier, second.jwt({}, { kid: "a", jwk: second.jwk }), "signature");
});

test("malformed, padded and oversized compact JWTs do not enter admission", async () => {
  const verifier = await primed();
  const jwt = first.jwt();

  for (const value of [
    "",
    "not.a.jwt",
    jwt + ".",
    jwt + "=",
    jwt.slice(0, -2),
    first.jwt({ extra: "x".repeat(WEB_APP_INIT_MAX_BYTES) }),
  ]) {
    refused(verifier, value, "malformed");
  }
});

test("a key miss refuses before any fetch, collapses concurrent misses and limits repeats across kids", async () => {
  let at = clock();
  let requests = 0;
  const reply = Promise.withResolvers<Response>();

  const verifier = await primed(
    async () => {
      requests++;

      return requests === 1 ? jwks() : reply.promise;
    },
    () => at
  );

  const rotated = second.jwt();
  refused(verifier, rotated, "issuer-unreachable");
  expect(requests).toBe(1);
  await Promise.resolve();
  expect(requests).toBe(2);
  refused(verifier, rotated, "issuer-unreachable");
  expect(check(verifier)).toBeInstanceOf(WebAppStatementClaims);
  reply.resolve(jwks(second.jwk));
  await verifier.prime();
  expect(check(verifier, rotated)).toBeInstanceOf(WebAppStatementClaims);
  refused(verifier, first.jwt(), "issuer-unreachable");
  refused(verifier, first.jwt({}, { kid: "another" }), "issuer-unreachable");
  await Promise.resolve();
  expect(requests).toBe(2);
  at += JWKS_REFETCH_MS;
  refused(verifier, first.jwt(), "issuer-unreachable");
  await Promise.resolve();
  expect(requests).toBe(3);
  verifier.stop();
});

test("a warm cache survives an outage only through the bounded grace, without repeated requests", async () => {
  let at = clock();
  let requests = 0;

  const verifier = await primed(
    async () => {
      requests++;

      return requests === 1 ? jwks(first.jwk, 60) : new Response(null, { status: 503 });
    },
    () => at
  );

  at += 60_000 + JWKS_OUTAGE_GRACE_MS - 1;
  expect(check(verifier)).toBeInstanceOf(WebAppStatementClaims);
  await Promise.resolve(expect(verifier.prime()).rejects.toThrow());
  at++;
  refused(verifier, first.jwt(), "issuer-unreachable");
  refused(verifier, second.jwt(), "issuer-unreachable");
  await Promise.resolve();
  expect(requests).toBe(2);
});

test("cold start retries a failed fetch then replaces keys at the JWKS max-age without handshakes", async () => {
  jest.useFakeTimers();
  const retry = Promise.withResolvers<Response>();
  const rotation = Promise.withResolvers<Response>();
  let requests = 0;

  const verifier = new StatementVerifier(
    issuer,
    async () => {
      requests++;

      if (requests === 1) throw new Error("offline");

      return requests === 2 ? retry.promise : rotation.promise;
    },
    clock
  );

  try {
    verifier.start();
    verifier.start();
    await Promise.resolve();
    expect(requests).toBe(1);
    await Promise.resolve(expect(verifier.prime()).rejects.toThrow("offline"));
    refused(verifier, first.jwt(), "issuer-unreachable");
    jest.advanceTimersByTime(JWKS_REFETCH_MS - 1);
    await Promise.resolve();
    expect(requests).toBe(1);
    jest.advanceTimersByTime(1);
    await Promise.resolve();
    expect(requests).toBe(2);
    retry.resolve(jwks(first.jwk, 60));
    await verifier.prime();
    expect(check(verifier, first.jwt())).toBeInstanceOf(WebAppStatementClaims);
    jest.advanceTimersByTime(60_000);
    await Promise.resolve();
    expect(requests).toBe(3);
    rotation.resolve(jwks(second.jwk, 60));
    await verifier.prime();
    expect(check(verifier, second.jwt())).toBeInstanceOf(WebAppStatementClaims);
    verifier.stop();
    jest.advanceTimersByTime(60_000);
    await Promise.resolve();
    expect(requests).toBe(3);
  } finally {
    verifier.stop();
    jest.useRealTimers();
  }
});

test("stop cancels a queued miss before I/O and discards keys", async () => {
  let requests = 0;

  const verifier = await primed(async () => {
    requests++;

    return jwks();
  });

  verifier.start();
  refused(verifier, second.jwt(), "issuer-unreachable");
  verifier.stop();
  await Promise.resolve();
  expect(requests).toBe(1);
  refused(verifier, first.jwt(), "route-off");
});

test.each(["stop", "timeout"])(
  "%s aborts the pending request and its late reply cannot replace newer keys",
  async (action) => {
    jest.useFakeTimers();
    const reply = Promise.withResolvers<Response>();
    const signals: Array<RequestInit["signal"]> = [];

    const verifier = new StatementVerifier(
      issuer,
      async (_, init) => {
        signals.push(init?.signal);

        return signals.length === 1 ? reply.promise : jwks(second.jwk);
      },
      clock
    );

    try {
      const pending = verifier.prime().catch((error: Error) => error);
      await Promise.resolve();

      if (action === "stop") verifier.stop();
      else jest.advanceTimersByTime(10_000);
      expect(signals[0]?.aborted).toBe(true);
      expect(await pending).toMatchObject({ name: "AbortError" });
      jest.useRealTimers();
      verifier.start();
      await verifier.prime();
      reply.resolve(jwks());
      await Bun.sleep(0);
      expect(check(verifier, second.jwt())).toBeInstanceOf(WebAppStatementClaims);
    } finally {
      verifier.stop();
      jest.useRealTimers();
    }
  }
);

test("keys are never requested over cleartext, even on loopback", async () => {
  let requests = 0;

  const verifier = new StatementVerifier(
    "http://localhost",
    async () => {
      requests++;

      return jwks();
    },
    clock
  );

  await Promise.resolve(expect(verifier.prime()).rejects.toThrow());
  expect(requests).toBe(0);
});

const badResponses: ReadonlyArray<readonly [string, () => Response]> = [
  ["redirect", () => Object.defineProperty(jwks(), "redirected", { value: true })],
  [
    "another origin",
    () => Object.defineProperty(jwks(), "url", { value: "https://other.test/api/auth/jwks" }),
  ],
  ["HTTP error", () => Response.json({ keys: [first.jwk] }, { status: 500 })],
  ["invalid JSON", () => new Response("not a JWKS")],
  [
    "too many bytes",
    () => new Response(JSON.stringify({ keys: [first.jwk] }) + " ".repeat(JWKS_MAX_BYTES)),
  ],
  [
    "too many keys",
    () =>
      Response.json({
        keys: Array.from({ length: 17 }, (_, i) => ({ ...first.jwk, kid: String(i) })),
      }),
  ],
  ["ambiguous key id", () => Response.json({ keys: [first.jwk, { ...second.jwk, kid: "a" }] })],
  ["no keys", () => Response.json({ keys: [] })],
];

test.each(badResponses)("priming rejects a JWKS response with %s", async (_, response) => {
  const verifier = new StatementVerifier(issuer, async () => response(), clock);
  await Promise.resolve(expect(verifier.prime()).rejects.toThrow());
  refused(verifier, first.jwt(), "issuer-unreachable");
});

test.each([
  { alg: "HS256" },
  { kty: "EC" },
  { crv: "X25519" },
  { use: "enc" },
  { key_ops: ["sign"] },
  { kid: undefined },
  { x: "bad" },
])("a JWKS key with %p is not a verification key", async (overrides) => {
  const request = async () => Response.json({ keys: [{ ...first.jwk, ...overrides }] });
  await Promise.resolve(expect(primed(request)).rejects.toThrow());
});
