/**
 * Which Hosts hold this iPhone's push key, and the key they get: once one that holds it is no
 * longer linked, the key is replaced (V-555). A Host is recorded before it is sent the key, so a
 * launch finds a rotation cut short from the record alone.
 */
import { Option, Schema } from "effect";

export interface PushKeysIo {
  /** The push key's public half; made on first use. */
  readonly key: () => Promise<string>;
  /** Replaces the push key; the new one's public half. */
  readonly rotate: () => Promise<string>;
  readonly load: () => Promise<string | null>;
  readonly save: (record: string) => Promise<void>;
}

/** The Hosts sent `key`, by relay address. Any other key was sent to none. */
const Holders = Schema.Struct({ key: Schema.String, hosts: Schema.Array(Schema.String) });

type Holders = typeof Holders.Type;

const HoldersJson = Schema.fromJsonString(Holders);

const decode = Schema.decodeUnknownOption(HoldersJson);

const encode = Schema.encodeSync(HoldersJson);

export interface PushKeys {
  /** The Hosts linked now, by relay address: call with each change, once they are loaded. */
  readonly linked: (hosts: ReadonlyArray<string>) => void;
  /** Tries again what the Keychain refused; does nothing when the key is right. */
  readonly retry: () => void;
  /** The key to register; null until it is known, and while it is being replaced. */
  readonly current: () => string | null;
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Records that `host` is about to be sent `key`. False when it must not be: the Host is not
   * linked any more, or the key was replaced.
   */
  readonly lend: (host: string, key: string) => Promise<boolean>;
}

export const createPushKeys = (io: PushKeysIo): PushKeys => {
  let linkedNow: ReadonlySet<string> | null = null;
  let held: Holders | null = null;
  let current: string | null = null;
  let work: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  const publish = (key: string | null) => {
    if (key === current) return;
    current = key;

    for (const listener of listeners) listener();
  };

  /** One at a time, in order; a failure is the caller's. */
  const queued = <A>(run: () => Promise<A>): Promise<A> => {
    const done = work.then(run, run);

    work = done.catch(() => undefined);

    return done;
  };

  const settle = async () => {
    held ??= Option.getOrNull(decode(await io.load()));

    // Never linked: no key to make yet.
    if (linkedNow === null || (held === null && linkedNow.size === 0)) return;
    const key = await io.key();

    // With no record, whom the key was sent to is unknown: it is replaced once.
    const right = held !== null && (held.key !== key || held.hosts.every((h) => linkedNow?.has(h)));

    if (right) return publish(key);
    publish(null);
    const fresh = await io.rotate();

    held = { key: fresh, hosts: [] };
    publish(fresh);
  };

  const retry = () => void queued(settle).catch(() => undefined);

  return {
    linked: (hosts) => {
      linkedNow = new Set(hosts);
      retry();
    },
    retry,
    current: () => current,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    lend: (host, key) =>
      queued(async () => {
        const may = () => key === current && linkedNow?.has(host) === true;

        if (!may()) return false;
        const hosts = held?.key === key ? held.hosts : [];

        if (!hosts.includes(host)) {
          const next = { key, hosts: [...hosts, host] };

          await io.save(encode(next));
          held = next;
        }

        return may();
      }),
  };
};
