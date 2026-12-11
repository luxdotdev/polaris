/**
 * The Hosts this iPhone is linked to, held in one place (18-4): a link or an unlink settling
 * changes the list as it is then, never a copy taken when it started, and the Keychain writes
 * land in the order the changes were made.
 */
import { type RevokingHost, unlinkFrom } from "./unlink.ts";

export interface LinkedHostsIo<H> {
  /** Keeps only `hosts` linked in the Keychain. */
  readonly keep: (hosts: ReadonlyArray<H>) => Promise<void>;
  /** Forgets every linked Host and this device's keys. */
  readonly forget: () => Promise<void>;
}

export interface LinkedHosts<H extends { readonly hostId: string }> {
  readonly current: () => ReadonlyArray<H>;
  readonly subscribe: (listener: () => void) => () => void;
  /** The list read from the Keychain at start: nothing to write. */
  readonly loaded: (hosts: ReadonlyArray<H>) => void;
  /** Adds `hosts` (one linked again replaces its old entry), then runs `save` after earlier writes. */
  readonly add: (hosts: ReadonlyArray<H>, save: () => Promise<void>) => Promise<void>;
  /**
   * Drops the `revoked` Hosts from the list as it is now and writes what is left, after earlier
   * writes; forgets the keys when none is left. Resolves with whether this drop left none.
   */
  readonly drop: (revoked: ReadonlySet<string>) => Promise<boolean>;
}

export const createLinkedHosts = <H extends { readonly hostId: string }>(
  io: LinkedHostsIo<H>
): LinkedHosts<H> => {
  let hosts: ReadonlyArray<H> = [];
  let writes: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  const set = (next: ReadonlyArray<H>) => {
    hosts = next;

    for (const listener of listeners) listener();
  };

  /** Runs `write` after every earlier one, settled or failed; its own failure is the caller's. */
  const queued = <A>(write: () => Promise<A>): Promise<A> => {
    const done = writes.then(write, write);

    writes = done.catch(() => undefined);

    return done;
  };

  return {
    current: () => hosts,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    loaded: set,
    add: async (added, save) => {
      const ids = new Set(added.map((host) => host.hostId));
      const before = hosts.filter((host) => ids.has(host.hostId));
      const without = () => hosts.filter((host) => !ids.has(host.hostId));

      set([...without(), ...added]);

      try {
        await queued(save);
      } catch (error) {
        // Not saved: the entries it replaced come back, as the Keychain still has them.
        set([...without(), ...before]);
        throw error;
      }
    },
    drop: async (revoked) => {
      const kept = hosts.filter((host) => !revoked.has(host.hostId));

      if (kept.length === hosts.length) return false;
      set(kept);
      await queued(() => (kept.length === 0 ? io.forget() : io.keep(kept)));

      return kept.length === 0;
    },
  };
};

export interface Unlinking<H> {
  /** Targets that didn't answer: they still trust this iPhone's key and stay linked. */
  readonly stillTrusting: ReadonlyArray<H>;
  /** This unlink left no Host linked: the keys are forgotten. */
  readonly none: boolean;
  /** The ids of the targets that revoked this iPhone. */
  readonly revoked: ReadonlySet<string>;
}

/** Revokes this iPhone on the `targets` still linked, then drops those that answered. */
export const unlinkLinked = async <H extends { readonly hostId: string }>(
  linked: LinkedHosts<H>,
  connections: ReadonlyArray<RevokingHost>,
  targets: ReadonlySet<string>,
  revoke: typeof unlinkFrom<H> = unlinkFrom
): Promise<Unlinking<H>> => {
  // A Host no longer linked has nothing to revoke; never forget the keys over it.
  if (!linked.current().some((host) => targets.has(host.hostId)))
    return { stillTrusting: [], none: false, revoked: new Set() };

  const { revoked, stillTrusting } = await revoke(linked.current(), connections, targets);
  const none = await linked.drop(revoked);

  return { stillTrusting, none, revoked };
};
