/**
 * The proof bound to the relay (README: Bound proofs, ADR 0154): old and new parties with old
 * and new relays, and a relay in the middle that passes on another relay's challenge.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  type Auth,
  decodeClientControl,
  decodeNonce,
  encodeControl,
  relayOrigin,
  type RelayRole,
  toBase64Url,
} from "@polaris/protocol/relay";
import {
  generateRelayIdentity,
  proveRelayKey,
  proveToRelay,
  type RelayIdentity,
} from "@polaris/protocol/relay/party";
import { Option, Predicate } from "effect";
import { TestParty } from "./testing/party.ts";
import { startTestRelay, type TestRelay } from "./testing/relay.ts";

type AuthMessage = typeof Auth.Type;

/** How a party answers a challenge it got at `url`. */
type Answer = (
  identity: RelayIdentity,
  nonce: Uint8Array,
  role: RelayRole,
  url: string
) => Pick<AuthMessage, "key" | "sig" | "relay">;

const newParty: Answer = (...challenge) => Option.getOrThrow(proveToRelay(...challenge));

/** What released apps send: they sign any nonce, for no relay in particular. */
const oldParty: Answer = (identity, nonce, role) => ({
  key: toBase64Url(identity.publicKey),
  sig: toBase64Url(proveRelayKey(identity, nonce, role)),
});

const RELAY = "wss://relay.example.com";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const startRelay = (
  origins: ReadonlyArray<string>,
  unboundProofs?: "take" | "refuse"
): TestRelay => {
  const relay = startTestRelay({ origins, ...(unboundProofs && { unboundProofs }) });
  cleanups.push(async () => void (await relay.stop()));

  return relay;
};

/**
 * A relay a party dials that is only a pipe to `target`. It hands on the target's challenge and
 * the party's answer, changed by `tamper`: a TLS proxy when `target` lists its origin, and
 * otherwise the malicious relay of the replay.
 */
const startPipe = (
  target: () => string,
  tamper: (auth: AuthMessage) => AuthMessage = (auth) => auth
) => {
  const upstreams = new Map<unknown, WebSocket>();

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open: (ws) => {
        const upstream = new WebSocket(target());
        upstreams.set(ws, upstream);
        upstream.addEventListener("message", (event) => ws.send(String(event.data)));
        upstream.addEventListener("close", (event) => ws.close(event.code, event.reason));
      },
      message: (ws, message) => {
        const auth = Option.getOrThrow(
          decodeClientControl(Predicate.isString(message) ? message : "")
        );

        if (auth.t === "auth") upstreams.get(ws)?.send(encodeControl(tamper(auth)));
      },
      close: (ws) => upstreams.get(ws)?.close(),
    },
  });

  cleanups.push(() => server.stop(true));

  return `ws://127.0.0.1:${server.port}/v1`;
};

/** Dials `url`, which the party knows as `dialled`, answers as `answer` and says how it ended. */
const signIn = async (
  answer: Answer,
  role: RelayRole,
  url: string,
  dialled = url
): Promise<{ readonly outcome: string; readonly bound: boolean }> => {
  const party = await TestParty.open(url, generateRelayIdentity());
  const challenge = await party.control("challenge");
  const nonce = Option.getOrThrow(decodeNonce(challenge.nonce));
  const proof = answer(party.identity, nonce, role, dialled);
  party.sendText(encodeControl({ t: "auth", role, ...proof }));

  const outcome = await party.control("ready").then(
    () => "ready",
    (error: Error) => error.message
  );

  await party.close();

  return { outcome, bound: proof.relay !== undefined };
};

describe("a proof bound to the relay", () => {
  const pairings = (["host", "device"] as const).flatMap((role) => [
    { role, party: "new", relay: "new", answer: newParty, origins: [RELAY], bound: true },
    { role, party: "new", relay: "old", answer: newParty, origins: [], bound: false },
    { role, party: "old", relay: "new", answer: oldParty, origins: [RELAY], bound: false },
    { role, party: "old", relay: "old", answer: oldParty, origins: [], bound: false },
  ]);

  test.each(pairings)(
    "a $party $role signs in to a $relay relay",
    async ({ role, answer, origins, bound }) => {
      const relay = startRelay(origins);

      expect(await signIn(answer, role, relay.url, `${RELAY}/v1`)).toEqual({
        outcome: "ready",
        bound,
      });
    }
  );

  test("a relay with several names takes a proof for each of them and for no other", async () => {
    const other = "wss://relay.example.net:8443";
    const relay = startRelay([RELAY, other]);

    const outcomes = await Promise.all(
      [RELAY, other, "wss://relay.example.net"].map(
        async (origin) => (await signIn(newParty, "device", relay.url, `${origin}/v1`)).outcome
      )
    );

    expect(outcomes).toEqual(["ready", "ready", "the relay closed the socket: 4401 other-relay"]);
  });
});

describe("a relay that refuses unbound proofs", () => {
  test("takes a new party and closes an older one, and its log tells them apart", async () => {
    const taking = startRelay([RELAY]);
    await signIn(newParty, "device", taking.url, `${RELAY}/v1`);
    await signIn(oldParty, "device", taking.url);
    await taking.stop();

    const bound = taking.events.flatMap((event) =>
      event.event === "relay.connection" ? [event.bound] : []
    );

    expect([bound.length, bound.filter(Boolean).length]).toEqual([2, 1]);

    const refusing = startRelay([RELAY], "refuse");

    expect((await signIn(newParty, "host", refusing.url, `${RELAY}/v1`)).outcome).toBe("ready");
    expect((await signIn(oldParty, "host", refusing.url)).outcome).toBe(
      "the relay closed the socket: 4401 unbound-proof"
    );
  });
});

describe("a party that refuses unbound proofs", () => {
  test.each([
    ["an older relay's", [], false],
    ["a new relay's", [RELAY], true],
  ] as const)("answers %s challenge: %p", async (_name, origins, answers) => {
    const party = await TestParty.open(startRelay(origins).url, generateRelayIdentity());
    const nonce = Option.getOrThrow(decodeNonce((await party.control("challenge")).nonce));
    const proof = proveToRelay(party.identity, nonce, "device", `${RELAY}/v1`, "refuse");
    await party.close();

    expect(Option.isSome(proof)).toBe(answers);
  });
});

describe("a relay passing on another relay's challenge", () => {
  const tampers: ReadonlyArray<[string, (auth: AuthMessage) => AuthMessage, string]> = [
    ["as it came", (auth) => auth, "other-relay"],
    ["renamed to the other relay", (auth) => ({ ...auth, relay: RELAY }), "auth-failed"],
    ["as an unbound proof", ({ role, key, sig }) => ({ t: "auth", role, key, sig }), "auth-failed"],
  ];

  for (const role of ["host", "device"] as const)
    test.each(tampers)(
      `can't sign in as a new ${role} with its answer, %s`,
      async (_name, tamper, reason) => {
        const victim = startRelay([RELAY]);
        const malicious = startPipe(() => victim.url, tamper);

        expect((await signIn(newParty, role, malicious)).outcome).toBe(
          `the relay closed the socket: 4401 ${reason}`
        );
      }
    );

  // The stated limits of the transition (ADR 0154): when one of these is refused, update the ADR.
  test.each([
    ["an old party's answer at a new relay", oldParty, [RELAY], "take", "ready"],
    ["a new party's answer at an old relay", newParty, [], "take", "ready"],
    [
      "an old party's answer at a relay that refuses unbound proofs",
      oldParty,
      [RELAY],
      "refuse",
      "the relay closed the socket: 4401 unbound-proof",
    ],
  ] as const)("with %s: %s", async (_name, answer, origins, unbound, outcome) => {
    const victim = startRelay(origins, unbound);

    expect(
      (
        await signIn(
          answer,
          "device",
          startPipe(() => victim.url)
        )
      ).outcome
    ).toBe(outcome);
  });
});

test("a relay behind a proxy takes the proof for the name parties dial", async () => {
  // The proxy's port is the origin, so it is known before the relay that lists it starts.
  let target = "";
  const proxied = startPipe(() => target);
  target = startRelay([relayOrigin(proxied)]).url;

  expect(await signIn(newParty, "device", proxied)).toEqual({ outcome: "ready", bound: true });
});
