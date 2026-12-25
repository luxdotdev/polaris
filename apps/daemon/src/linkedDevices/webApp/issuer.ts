import {
  type HostInfo,
  PROTOCOL_VERSION,
  type SignedWebAppHostRegistration,
  WEB_APP_MAX_BROWSERS,
  WEB_APP_RECOVERY_LIFETIME_S,
  WEB_APP_STATEMENT_LIFETIME_S,
  WebAppRecoveryChallenge,
  WebAppRecoveryApproval,
  webAppRecoveryMessage,
  type WebAppAccount,
  WebAppHostFeed,
  WebAppHostRegistration,
  webAppHostRegistrationMessage,
} from "@polaris/protocol";
import { toBase64Url } from "@polaris/protocol/relay";
import { Redacted, Schedule, Schema } from "effect";
import { isIssuerUrl } from "../../shares/issuerUrl.ts";
import type { Fetch } from "../../shares/jwks.ts";
import type { HostRelayKeys } from "../keys.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(WebAppHostRegistration));

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(WebAppHostFeed));

const MAX_FEED_BYTES = 128 * 1024;

const WAIT_SECONDS = 60;

export const valid = (issuer: string) => issuer.startsWith("https://") && isIssuerUrl(issuer);

export const backoff = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("1 minute"),
]);

export const signRegistration = async (
  account: Pick<WebAppAccount, "issuer" | "personId">,
  host: HostInfo,
  relayUrl: string,
  keys: HostRelayKeys
): Promise<SignedWebAppHostRegistration> => {
  const { signEd25519 } = await import("@polaris/protocol/relay/party");

  const registration = encode({
    v: 1,
    hostId: host.hostId,
    name: host.hostname.slice(0, 100),
    relayUrl,
    relayAddress: keys.address,
    noiseKey: toBase64Url(keys.noise.publicKey),
    issuer: account.issuer,
    personId: account.personId,
    protocolVersion: PROTOCOL_VERSION,
    daemonVersion: host.daemonVersion,
    issuedAt: new Date().toISOString(),
  });

  return {
    registration,
    key: toBase64Url(keys.identity.publicKey),
    sig: toBase64Url(signEd25519(keys.identity, webAppHostRegistrationMessage(registration))),
  };
};

export interface Endpoint {
  readonly issuer: string;
  readonly hostId: string;
  readonly capability: Redacted.Redacted<string>;
  readonly request: Fetch;
}

const hostUrl = (endpoint: Endpoint) =>
  `${endpoint.issuer}/v1/hosts/${encodeURIComponent(endpoint.hostId)}`;

const auth = (endpoint: Endpoint) => `Capability ${Redacted.value(endpoint.capability)}`;

const challengeOf = Schema.decodeUnknownSync(Schema.fromJsonString(WebAppRecoveryChallenge));

const approvalOf = Schema.encodeSync(Schema.fromJsonString(WebAppRecoveryApproval));

/** A code goes only to the pinned issuer. Sign the local Account and Host, not fields from the response. */
export const approveRecovery = async (
  endpoint: Endpoint,
  account: WebAppAccount,
  host: HostInfo,
  keys: HostRelayKeys,
  code: Redacted.Redacted<string>,
  cancel: AbortSignal
) => {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(10_000)]);
  const { fromIssuer, readCapped } = await import("../../shares/body.ts");

  const post = async (path: string, body: Record<string, string>) => {
    signal.throwIfAborted();

    const reply = await endpoint.request(`${hostUrl(endpoint)}/recovery${path}`, {
      method: "POST",
      redirect: "error",
      signal,
      body: JSON.stringify(body),
      headers: { Authorization: auth(endpoint), "Content-Type": "application/json" },
    });

    if (!fromIssuer(reply, endpoint.issuer) || reply.status >= 500)
      throw new Error("Unexpected account server response");

    return reply;
  };

  const result = await post("", { code: Redacted.value(code) });

  if (result.status !== 200) {
    await result.body?.cancel();

    return false;
  }

  const { challenge, exp } = challengeOf(await readCapped(result, 1024));
  const now = Math.floor(Date.now() / 1000);

  if (exp <= now || exp > now + WEB_APP_RECOVERY_LIFETIME_S) return false;
  const { signEd25519 } = await import("@polaris/protocol/relay/party");
  signal.throwIfAborted();

  const approval = approvalOf({
    issuer: account.issuer,
    personId: account.personId,
    hostId: host.hostId,
    challenge,
    exp,
  });

  const reply = await post("/approve", {
    approval,
    key: toBase64Url(keys.identity.publicKey),
    sig: toBase64Url(signEd25519(keys.identity, webAppRecoveryMessage(approval))),
  });

  await reply.body?.cancel();

  return reply.status === 204;
};

// The Desktop App posts the initial registration. Only this Host's capability goes on later requests.
export const updateListing = async (
  endpoint: Endpoint,
  signed: SignedWebAppHostRegistration | null,
  signal: AbortSignal
) => {
  signal.throwIfAborted();
  const timeout = AbortSignal.timeout(10_000);

  const response = await endpoint.request(hostUrl(endpoint), {
    redirect: "error",
    signal: AbortSignal.any([signal, timeout]),
    headers: { Authorization: auth(endpoint), "Content-Type": "application/json" },
    ...(signed === null ? { method: "DELETE" } : { method: "PUT", body: JSON.stringify(signed) }),
  });

  await response.body?.cancel();
  const { fromIssuer } = await import("../../shares/body.ts");

  if (!fromIssuer(response, endpoint.issuer)) throw new Error("Unexpected account server");

  // A missing or revoked binding is terminal: there is nothing this capability can update or delete.
  if (!response.ok && response.status !== 401 && response.status !== 404)
    throw new Error("Could not update the host listing");
};

const poll = async (endpoint: Endpoint, signal: AbortSignal, etag: string | null) => {
  const headers = new Headers({ Authorization: auth(endpoint) });

  if (etag !== null) headers.set("If-None-Match", etag);

  const response = await endpoint.request(`${hostUrl(endpoint)}/browsers?wait=${WAIT_SECONDS}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout((WAIT_SECONDS + 10) * 1000)]),
  });

  const { fromIssuer, readCapped } = await import("../../shares/body.ts");

  if (!fromIssuer(response, endpoint.issuer)) throw new Error("Unexpected account server");

  if (response.status === 401 || response.status === 404) {
    void response.body?.cancel().catch(function ignored() {
      // The binding is gone regardless of whether its response body closed cleanly.
    });

    return null;
  }

  if (response.status === 304 && etag !== null) return { etag, feed: null };

  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error("Could not list browsers");
  }

  const feed = decode(await readCapped(response, MAX_FEED_BYTES));

  if (
    feed.browsers.length > WEB_APP_MAX_BROWSERS ||
    new Set(feed.passkeys.map((p) => p.passkeyId)).size !== feed.passkeys.length
  )
    throw new Error("Invalid account device list");

  return { etag: response.headers.get("etag"), feed };
};

/** The clock and timers the poll runs on; its model steps its own. */
export interface PollClock {
  readonly now: () => number;
  /** Runs `run` after `ms`; the result cancels it. */
  readonly after: (run: () => void, ms: number) => () => void;
}

const systemClock: PollClock = {
  now: () => Date.now(),
  after: (run, ms) => {
    const timer = setTimeout(run, ms);

    return () => clearTimeout(timer);
  },
};

/** How long the last answer from the Account Server admits browsers: one statement's life (ADR 0148). */
export const ISSUER_SILENCE_MS = WEB_APP_STATEMENT_LIFETIME_S * 1000;

/**
 * Whether the Account Server has answered within `ISSUER_SILENCE_MS`; building it counts as an
 * answer. `lapsed` runs once per silence. The timer can stop while the Host sleeps, so `fresh`
 * reads the clock.
 */
const issuerContact = (clock: PollClock, signal: AbortSignal, lapsed: () => void) => {
  let last = 0;
  let quiet = false;
  let cancel = () => {};

  const lapse = () => {
    if (quiet || signal.aborted) return;
    quiet = true;
    cancel();
    lapsed();
  };

  const answered = () => {
    cancel();

    if (signal.aborted) return;
    last = clock.now();
    quiet = false;
    cancel = clock.after(lapse, ISSUER_SILENCE_MS);
  };

  answered();
  signal.addEventListener(
    "abort",
    function cancelLapse() {
      cancel();
    },
    { once: true }
  );

  return {
    answered,
    fresh: () => {
      if (clock.now() - last >= ISSUER_SILENCE_MS) lapse();

      return !quiet;
    },
  };
};

/** One outstanding request. The signal also fences a late answer after disable or a change of Account. */
export const watchIssuer = (
  endpoint: Endpoint,
  signal: AbortSignal,
  apply: (feed: WebAppHostFeed | null) => void,
  gone: () => void,
  lapsed: () => void,
  clock: PollClock = systemClock
) => {
  let etag: string | null = null;
  let backoff = 1000;
  let cancel = () => {};

  // The browsers were dropped, so the next answer must list them again, not say "unchanged".
  const contact = issuerContact(clock, signal, () => {
    etag = null;
    lapsed();
  });

  const next = async () => {
    const started = clock.now();

    try {
      const answer = await poll(endpoint, signal, etag);

      if (signal.aborted) return;

      if (answer === null) {
        gone();

        return;
      }

      // A lapse during this request dropped the browsers: ask again for the whole list.
      if (answer.feed === null && etag === null) {
        cancel = clock.after(next, 0);

        return;
      }

      contact.answered();
      apply(answer.feed);
      etag = answer.etag;
      backoff = 1000;
      // A server that ignores wait or If-None-Match must not turn this into a busy loop.
      cancel = clock.after(next, Math.max(0, 1000 - (clock.now() - started)));
    } catch {
      if (signal.aborted) return;
      cancel = clock.after(next, backoff);
      backoff = Math.min(60_000, backoff * 2);
    }
  };

  signal.addEventListener(
    "abort",
    function cancelPoll() {
      cancel();
    },
    { once: true }
  );
  void next();

  return contact;
};
