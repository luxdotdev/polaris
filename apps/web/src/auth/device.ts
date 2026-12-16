import { WEB_APP_BROWSER_IDLE_EXPIRY_MS } from "@polaris/protocol";
import { relayAddress } from "@polaris/protocol/relay";
import { generateRelayIdentity, relayIdentityFromSeed } from "@polaris/protocol/relay/party";
import { Schema } from "effect";
import type { WebDeviceKeys } from "../bridge/credentials.ts";

const Stored = Schema.Struct({
  account: Schema.String,
  lastUsed: Schema.Number,
  privateKey: Schema.instanceOf(CryptoKey),
  publicKey: Schema.Uint8Array,
  // The separate Ed25519 Relay identity authenticates only to the Relay, never to a Host.
  relaySeed: Schema.Uint8Array,
});

export type StoredDevice = typeof Stored.Type;

export class BrowserUnsupported extends Error {
  override name = "BrowserUnsupported";
  constructor() {
    super("This browser needs WebCrypto X25519, IndexedDB and Web Locks to open Polaris.");
  }
}

const generate = async (account: string): Promise<StoredDevice> => {
  try {
    const pair = await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);

    if (pair.privateKey.extractable) throw new BrowserUnsupported();

    return {
      account,
      lastUsed: Date.now(),
      privateKey: pair.privateKey,
      publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
      relaySeed: generateRelayIdentity().secretKey.slice(0, 32),
    };
  } catch {
    throw new BrowserUnsupported();
  }
};

export const deviceKeys = async (device: StoredDevice): Promise<WebDeviceKeys> => {
  const identity = relayIdentityFromSeed(device.relaySeed);
  const { privateKey, publicKey } = device;

  if (
    privateKey.extractable ||
    privateKey.algorithm.name !== "X25519" ||
    privateKey.type !== "private"
  )
    throw new BrowserUnsupported();

  return {
    identity,
    address: await relayAddress(identity.publicKey),
    noise: {
      publicKey,
      derive: async (peer) => {
        const remote = await crypto.subtle.importKey(
          "raw",
          Uint8Array.from(peer),
          "X25519",
          false,
          []
        );

        return new Uint8Array(
          await crypto.subtle.deriveBits({ name: "X25519", public: remote }, privateKey, 256)
        );
      },
    },
  };
};

const transact = <T>(
  factory: IDBFactory,
  operation: (store: IDBObjectStore) => IDBRequest,
  decode: (request: IDBRequest) => T
): Promise<T> =>
  new Promise((resolve, reject) => {
    const open = factory.open("polaris-web-device", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;

      try {
        const transaction = db.transaction("keys", "readwrite");
        const request = operation(transaction.objectStore("keys"));
        transaction.oncomplete = () => {
          try {
            resolve(decode(request));
          } catch (error) {
            reject(error);
          }
        };

        transaction.onabort = () => reject(transaction.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });

/** Call under the origin's Web Lock, including any subsequent registration or deletion. */
export const deviceStore = (factory: IDBFactory) => {
  const save = async (device: StoredDevice) => {
    await transact(
      factory,
      (store) => store.put({ ...device, lastUsed: Date.now() }, "current"),
      () => undefined
    );
  };

  return {
    save,
    load: async (account: string) => {
      const stored = await transact(
        factory,
        (store) => store.get("current"),
        (request) => Schema.decodeUnknownSync(Schema.UndefinedOr(Stored))(request.result)
      );

      if (stored !== undefined) {
        if (
          account === stored.account &&
          Date.now() - stored.lastUsed < WEB_APP_BROWSER_IDLE_EXPIRY_MS
        )
          return stored;
      }

      const device = await generate(account);
      await save(device);

      return device;
    },
    delete: async () => {
      await transact(
        factory,
        (store) => store.clear(),
        () => undefined
      );
    },
  };
};
