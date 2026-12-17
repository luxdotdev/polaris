/** Web App admission (ADR 0148): only the pinned Account Server's cached keys enter the handshake. */
import { createPublicKey, type KeyObject, verify as verifySignature } from "node:crypto";
import {
  type PersonId,
  WEB_APP_INIT_MAX_BYTES,
  WEB_APP_PASSKEY_AMR,
  WEB_APP_STATEMENT_CLOCK_SKEW_S,
  WEB_APP_STATEMENT_LIFETIME_S,
  WEB_APP_STATEMENT_TYP,
  webAppPasskeyStale,
  WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import type { RelayAddress } from "@polaris/protocol/relay";
import { Option, Schema } from "effect";
import { fromIssuer, readCapped } from "../../shares/body.ts";
import {
  type Fetch,
  isIssuerUrl,
  JWKS_MAX_BYTES,
  JWKS_OUTAGE_GRACE_MS,
  JWKS_REFETCH_MS,
  jwksMaxAge,
} from "../../shares/jwks.ts";

const Kid = Schema.NonEmptyString.check(Schema.isMaxLength(256));

const decodeHeader = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      alg: Schema.Literal("EdDSA"),
      typ: Schema.optionalKey(Schema.String),
      kid: Kid,
      crit: Schema.optionalKey(Schema.Never),
      b64: Schema.optionalKey(Schema.Literal(true)),
    })
  )
);

const decodeClaims = Schema.decodeUnknownSync(Schema.fromJsonString(WebAppStatementClaims));

const decodeJwks = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ keys: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(16)) })
  )
);

const decodeKey = Schema.decodeUnknownOption(
  Schema.Struct({
    kid: Kid,
    kty: Schema.Literal("OKP"),
    crv: Schema.Literal("Ed25519"),
    x: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
    alg: Schema.optionalKey(Schema.Literal("EdDSA")),
    use: Schema.optionalKey(Schema.Literal("sig")),
    key_ops: Schema.optionalKey(Schema.Array(Schema.String)),
  })
);

// Buffer accepts padding, non-URL characters and non-zero trailing bits. Compact JWTs don't.
const bytes = (part: string) => {
  const decoded = Buffer.from(part, "base64url");

  if (decoded.toString("base64url") !== part) throw new Error("invalid base64url");

  return decoded;
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

const fetchKeys = async (issuer: string, request: Fetch, signal: AbortSignal) => {
  if (!isIssuerUrl(issuer) || !issuer.startsWith("https://"))
    throw new Error("expected a TLS issuer");
  signal.throwIfAborted();
  const response = await request(`${issuer}/api/auth/jwks`, { redirect: "error", signal });

  if (!response.ok || !fromIssuer(response, issuer)) {
    await response.body?.cancel();
    throw new Error("could not fetch the pinned issuer's JWKS");
  }

  const body = await readCapped(response, JWKS_MAX_BYTES);

  if (body === null) throw new Error("the JWKS is too large");
  const keys = new Map<string, KeyObject>();

  for (const raw of decodeJwks(body).keys) {
    const jwk = Option.getOrNull(decodeKey(raw));

    if (!jwk || (jwk.key_ops && !jwk.key_ops.includes("verify"))) continue;
    const { kid, kty, crv, x } = jwk;

    if (keys.has(kid)) throw new Error("ambiguous JWKS key id");
    bytes(x);
    keys.set(kid, createPublicKey({ format: "jwk", key: { kty, crv, x } }));
  }

  if (keys.size === 0) throw new Error("no Ed25519 verification keys in the JWKS");

  return { keys, age: jwksMaxAge(response.headers.get("cache-control")) };
};

const reject = (reason: WebAppStatementRejected["reason"]) =>
  new WebAppStatementRejected({ reason });

const expired = ({ iat, nbf, exp }: WebAppStatementClaims, nowS: number) =>
  // No skew after exp: revoking a browser must cut access within the statement's lifetime.
  exp <= nowS ||
  Math.max(iat, nbf ?? iat) >= exp ||
  Math.max(iat, nbf ?? iat) > nowS + WEB_APP_STATEMENT_CLOCK_SKEW_S ||
  exp - iat > WEB_APP_STATEMENT_LIFETIME_S;

export class StatementVerifier {
  private keys = new Map<string, KeyObject>();
  private staleAt = 0;
  private refetchAt = 0;
  private pending: { controller: AbortController; promise: Promise<void> } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private stopped = false;

  constructor(
    private readonly issuer: string,
    private readonly request: Fetch,
    private readonly now: () => number
  ) {}

  /** A cold start fetches now. After a successful prime the first refresh waits for max-age. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    this.running = false;
    clearTimeout(this.timer);
    this.pending?.controller.abort();
    this.pending = undefined;
    this.keys.clear();
    this.staleAt = this.refetchAt = 0;
  }

  private schedule(): void {
    if (!this.running || this.pending) return;
    const delay = Math.max(this.staleAt, this.refetchAt) - this.now();

    if (delay <= 0) {
      this.refresh();

      return;
    }

    this.timer = setTimeout(this.refresh, delay);
    this.timer.unref();
  }

  private readonly refresh = () => {
    void this.prime().catch(function unavailable() {
      // The next scheduled attempt retries. Keep the last good keys only through the outage grace.
    });
  };

  /** One request at a time, including through body consumption. Never start I/O inline in verify. */
  prime(): Promise<void> {
    if (this.stopped) return Promise.reject(new Error("Web App access stopped"));

    if (this.pending) return this.pending.promise;
    clearTimeout(this.timer);
    const controller = new AbortController();
    const promise = this.load(controller);
    this.pending = { controller, promise };

    return promise;
  }

  private async load(controller: AbortController): Promise<void> {
    await Promise.resolve();
    const { signal } = controller;
    signal.throwIfAborted();

    const timeout = setTimeout(function expireFetch() {
      controller.abort();
    }, 10_000);

    const aborted = new Promise<never>(function watchAbort(_, fail) {
      signal.addEventListener(
        "abort",
        function onAbort() {
          fail(signal.reason);
        },
        { once: true }
      );
    });

    try {
      const { keys, age } = await Promise.race([
        fetchKeys(this.issuer, this.request, signal),
        aborted,
      ]);

      signal.throwIfAborted();

      this.keys = keys;
      this.staleAt = this.now() + age;
    } catch (error) {
      if (this.pending?.controller === controller) this.refetchAt = this.now() + JWKS_REFETCH_MS;
      throw error;
    } finally {
      clearTimeout(timeout);

      if (this.pending?.controller === controller) {
        this.pending = undefined;
        this.schedule();
      }
    }
  }

  private keyFor(kid: string): KeyObject | undefined {
    const now = this.now();
    const key = this.keys.get(kid);

    if ((!key || now >= this.staleAt) && now >= this.refetchAt && !this.pending) {
      this.refetchAt = now + JWKS_REFETCH_MS;
      this.refresh();
    }

    return now < this.staleAt + JWKS_OUTAGE_GRACE_MS ? key : undefined;
  }

  verify(
    statement: string,
    personId: PersonId,
    noiseKey: string,
    address: RelayAddress
  ): WebAppStatementClaims | WebAppStatementRejected {
    if (this.stopped) return reject("route-off");
    const claims = this.authenticate(statement);

    if (claims instanceof WebAppStatementRejected) return claims;

    if (claims.iss !== this.issuer) return reject("issuer");

    if (claims.aud !== this.issuer) return reject("type");

    if (claims.sub !== personId) return reject("person");
    const nowS = Math.floor(this.now() / 1000);

    if (expired(claims, nowS)) return reject("expired");

    if (!claims.amr.includes(WEB_APP_PASSKEY_AMR)) return reject("passkey");

    if (webAppPasskeyStale(claims, nowS)) return reject("passkey-stale");

    if (claims.cnf.noiseKey !== noiseKey) return reject("device");

    if (claims.cnf.relayAddress !== address) return reject("address");

    return claims;
  }

  private authenticate(statement: string): WebAppStatementClaims | WebAppStatementRejected {
    if (statement.length > WEB_APP_INIT_MAX_BYTES) return reject("malformed");
    const [head, body, signature, extra] = statement.split(".");

    if (!head || !body || !signature || extra !== undefined) return reject("malformed");

    try {
      const header = decodeHeader(utf8.decode(bytes(head)));

      if (header.typ !== WEB_APP_STATEMENT_TYP) return reject("type");
      const proof = bytes(signature);

      if (proof.length !== 64) return reject("malformed");
      const key = this.keyFor(header.kid);

      if (!key) return reject("issuer-unreachable");

      if (!verifySignature(null, Buffer.from(`${head}.${body}`), key, proof))
        return reject("signature");

      return decodeClaims(utf8.decode(bytes(body)));
    } catch {
      return reject("malformed");
    }
  }
}
