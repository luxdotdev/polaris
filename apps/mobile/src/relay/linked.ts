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
  /** The generation of the latest link: a revocation issued now covers the entries up to it. */
  readonly generation: () => number;
  /** Hosts that revoked this iPhone whose Keychain write failed: an unlink only writes again. */
  readonly revokedUnwritten: () => ReadonlySet<string>;
  /**
   * Drops the `revoked` Hosts linked at or before generation `issued` from the list as it is now
   * and writes what is left, after earlier writes; forgets the keys when none is left. A failed
   * write puts the entries back as revoked but unwritten. Resolves with whether it left none.
   */
  readonly drop: (revoked: ReadonlySet<string>, issued: number) => Promise<boolean>;
}

export const createLinkedHosts = <H extends { readonly hostId: string }>(
  io: LinkedHostsIo<H>
): LinkedHosts<H> => {
  let hosts: ReadonlyArray<H> = [];
  let latest = 0;
  // The generation each entry was linked in; 0 for the list read at start.
  const generations = new Map<string, number>();
  const unwritten = new Set<string>();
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
    generation: () => latest,
    revokedUnwritten: () => unwritten,
    add: async (added, save) => {
      const ids = new Set(added.map((host) => host.hostId));
      const before = hosts.filter((host) => ids.has(host.hostId));
      const beforeGenerations = before.map((host) => generations.get(host.hostId) ?? 0);
      const beforeUnwritten = before.filter((host) => unwritten.has(host.hostId));
      const without = () => hosts.filter((host) => !ids.has(host.hostId));

      latest += 1;

      for (const id of ids) {
        generations.set(id, latest);
        unwritten.delete(id);
      }

      set([...without(), ...added]);

      try {
        await queued(save);
      } catch (error) {
        // Not saved: the entries it replaced come back, as the Keychain still has them.
        for (const id of ids) generations.delete(id);
        before.forEach((host, i) => generations.set(host.hostId, beforeGenerations[i] ?? 0));

        for (const host of beforeUnwritten) unwritten.add(host.hostId);
        set([...without(), ...before]);
        throw error;
      }
    },
    drop: async (revoked, issued) => {
      // A Host linked again after the revocation was issued keeps its new entry.
      const covered = (host: H) =>
        revoked.has(host.hostId) && (generations.get(host.hostId) ?? 0) <= issued;

      const dropped = hosts.filter(covered);
      const kept = hosts.filter((host) => !covered(host));

      if (dropped.length === 0) return false;
      set(kept);

      try {
        await queued(() => (kept.length === 0 ? io.forget() : io.keep(kept)));
      } catch (error) {
        // The Keychain still holds them: they come back so Unlink can write again.
        const back = dropped.filter((host) => !hosts.some((h) => h.hostId === host.hostId));

        for (const host of back) unwritten.add(host.hostId);
        set([...hosts, ...back]);
        throw error;
      }

      for (const host of dropped) unwritten.delete(host.hostId);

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

  const issued = linked.generation();
  // A Host that revoked this iPhone already is not asked again: its write is what failed.
  const already = new Set([...targets].filter((id) => linked.revokedUnwritten().has(id)));
  const ask = new Set([...targets].filter((id) => !already.has(id)));

  const asked =
    ask.size === 0
      ? { revoked: new Set<string>(), stillTrusting: [] }
      : await revoke(linked.current(), connections, ask);

  const revoked = new Set([...already, ...asked.revoked]);
  const { stillTrusting } = asked;
  const none = await linked.drop(revoked, issued);

  return { stillTrusting, none, revoked };
};
