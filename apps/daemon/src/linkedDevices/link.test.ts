import { expect, test } from "bun:test";
import {
  authMessage,
  BOUND_NONCE_PREFIX,
  boundAuthMessage,
  fromBase64Url,
  verifyEd25519,
} from "@polaris/protocol/relay";
import { Option } from "effect";
import { browser, relayFixture } from "./link.testing.ts";

test("ready reconciles a feed delivered after auth without waiting for a changed poll", async () => {
  const relay = relayFixture();

  try {
    relay.challenge();
    relay.feed(true);
    expect(relay.frames()).toEqual([{ t: "auth", peers: [] }]);
    // All later polls return 304, so there is no second peersChanged notification.
    relay.ready();
    expect(relay.frames()).toEqual([
      { t: "auth", peers: [] },
      { t: "peers", peers: [browser] },
    ]);
    await relay.reconnect();
    relay.challenge();
    relay.feed(false);
    relay.feed(true);
    relay.feed(false);
    relay.ready();
    expect(relay.frames()).toEqual([
      { t: "auth", peers: [browser] },
      { t: "peers", peers: [] },
    ]);
    await relay.reconnect();
    relay.feed(true);
    relay.challenge();
    relay.ready();
    expect(relay.frames()).toEqual([{ t: "auth", peers: [browser] }]);
  } finally {
    relay.stop();
  }
});

const bytes = (text: string) => Option.getOrThrow(fromBase64Url(text));

test("a Host's proof is bound to the relay it dialled when the nonce asks for it", async () => {
  const relay = relayFixture();
  const nonce = crypto.getRandomValues(new Uint8Array(32));

  try {
    relay.challenge(nonce);
    const unbound = relay.proofs()[0]!;
    expect(unbound.relay).toBeUndefined();
    expect(
      await verifyEd25519(bytes(unbound.key), authMessage(nonce, "host"), bytes(unbound.sig))
    ).toBe(true);

    await relay.reconnect();
    nonce.set(BOUND_NONCE_PREFIX);
    relay.challenge(nonce);
    const bound = relay.proofs()[0]!;
    const message = boundAuthMessage(nonce, "host", "wss://relay.test");
    expect(bound.relay).toBe("wss://relay.test");
    expect(await verifyEd25519(bytes(bound.key), message, bytes(bound.sig))).toBe(true);
  } finally {
    relay.stop();
  }
});

test.each([31, 33])("a Host signs no nonce of %d bytes and closes the socket", (length) => {
  const relay = relayFixture();

  try {
    relay.challenge(new Uint8Array(length));
    expect(relay.closed()).toBe(true);
    expect(relay.proofs()).toEqual([]);
  } finally {
    relay.stop();
  }
});
