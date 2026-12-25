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
  /**
   * Replaces the ids of the Hosts that revoked this iPhone and may still be in the Keychain, so
   * a relaunch finishes their unlink (ENG-1630).
   */
  readonly mark: (hostIds: ReadonlyArray<string>) => Promise<void>;
  /** Told as Hosts leave the list, before any write: what the phone kept of them goes too. */
  readonly dropped?: (hostIds: ReadonlyArray<string>) => void;
}

export interface LinkedHosts<H extends { readonly hostId: string }> {
  readonly current: () => ReadonlyArray<H>;
  readonly subscribe: (listener: () => void) => () => void;
  /** An unlink that left no Host is still forgetting the keys; refused, the Host comes back. */
  readonly forgetting: () => boolean;
  /** The list read from the Keychain at start, and the ids marked as revoked in it. */
  readonly loaded: (hosts: ReadonlyArray<H>, revoked?: ReadonlySet<string>) => void;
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
  // Each revoked Host the Keychain may still hold, and the drop that is writing it out.
  const unwritten = new Map<string, number>();
  // Hosts whose refused drop a pending link replaced: the Keychain has them if it fails too.
  const replaced = new Map<string, H>();
  let drops = 0;
  let forgets = 0;
  let writes: Promise<unknown> = Promise.resolve();
  let marks: Promise<unknown> = Promise.resolve();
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

  /** Writes the marks as they are when its turn comes, without waiting for `writes`. */
  const mark = (): Promise<void> => {
    const write = () => io.mark([...unwritten.keys()]);
    const done = marks.then(write, write);

    marks = done.catch(() => undefined);

    return done;
  };

  /** Without its mark, only a relaunch before the write lands forgets the revocation. */
  const tryMark = () => mark().catch(() => undefined);

  return {
    current: () => hosts,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    forgetting: () => forgets > 0,
    loaded: (stored, revoked = new Set()) => {
      for (const { hostId } of stored) if (revoked.has(hostId)) unwritten.set(hostId, drops);
      set(stored);
    },
    generation: () => latest,
    revokedUnwritten: () => new Set(unwritten.keys()),
    add: async (added, save) => {
      const ids = new Set(added.map((host) => host.hostId));
      const before = hosts.filter((host) => ids.has(host.hostId));
      const without = () => hosts.filter((host) => !ids.has(host.hostId));

      latest += 1;

      for (const id of ids) {
        generations.set(id, latest);
        unwritten.delete(id);
      }

      set([...without(), ...added]);

      try {
        await queued(async () => {
          // First: a mark left beside the new link would drop it at the next launch.
          await mark();
          await save();
        });
      } catch (error) {
        // Not saved: the entries it replaced come back, as the Keychain still has them. Their
        // Hosts linked this iPhone again just now, so no earlier revocation covers them.
        const undone = [...ids].flatMap((id) => replaced.get(id) ?? []);

        for (const id of ids) replaced.delete(id);
        set([...without(), ...before, ...undone]);
        await tryMark();
        throw error;
      }

      for (const id of ids) replaced.delete(id);
    },
    drop: async (revoked, issued) => {
      // A Host linked again after the revocation was issued keeps its new entry.
      const covered = (host: H) =>
        revoked.has(host.hostId) && (generations.get(host.hostId) ?? 0) <= issued;

      const dropped = hosts.filter(covered);
      const kept = hosts.filter((host) => !covered(host));

      if (dropped.length === 0) return false;
      const drop = ++drops;
      const emptied = kept.length === 0;
      let stay = kept;

      for (const host of dropped) unwritten.set(host.hostId, drop);

      if (emptied) forgets += 1;
      io.dropped?.(dropped.map(({ hostId }) => hostId));
      set(kept);

      const marked = tryMark();

      try {
        await queued(async () => {
          await marked;
          // A Host whose link was refused since then was never in the Keychain to keep.
          stay = kept.filter(
            ({ hostId }) => unwritten.has(hostId) || hosts.some((host) => host.hostId === hostId)
          );
          await (stay.length === 0 ? io.forget() : io.keep(stay));
        });
      } catch (error) {
        // The Keychain still holds them: they come back so Unlink can write again.
        const back = dropped.filter((host) => unwritten.get(host.hostId) === drop);

        for (const host of dropped)
          if (hosts.some(({ hostId }) => hostId === host.hostId)) replaced.set(host.hostId, host);

        if (emptied) forgets -= 1;
        set([...hosts, ...back]);
        throw error;
      }

      const held = new Set(stay.map((host) => host.hostId));

      // An earlier drop's refused Host left the Keychain with this write too.
      const gone = new Set(
        [
          ...dropped.filter((host) => unwritten.get(host.hostId) === drop),
          ...hosts.filter((host) => unwritten.has(host.hostId)),
        ].flatMap(({ hostId }) => (held.has(hostId) ? [] : [hostId]))
      );

      for (const id of gone) unwritten.delete(id);

      if (emptied) forgets -= 1;
      set(hosts.filter((host) => !gone.has(host.hostId)));
      // Not awaited: a link waiting on this write may finish before the caller hears of it.
      void tryMark();

      return stay.length === 0;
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

/** Loads what the Keychain held at start, then finishes the unlinks its marks say were cut short. */
export const restoreLinked = async <H extends { readonly hostId: string }>(
  linked: LinkedHosts<H>,
  hosts: ReadonlyArray<H>,
  revoked: ReadonlySet<string>
): Promise<void> => {
  linked.loaded(hosts, revoked);
  // Refused again: the Host stays listed, and Unlink only has to write.
  await linked.drop(linked.revokedUnwritten(), linked.generation()).catch(() => undefined);
};

/**
 * Revokes this iPhone on the `targets` still linked, then drops those that answered. A target
 * that answers only after the wait is dropped then, and `onLate` hears of it.
 */
export const unlinkLinked = async <H extends { readonly hostId: string }>(
  linked: LinkedHosts<H>,
  connections: ReadonlyArray<RevokingHost>,
  targets: ReadonlySet<string>,
  revoke: typeof unlinkFrom<H> = unlinkFrom,
  onLate: (unlinked: Omit<Unlinking<H>, "stillTrusting">) => void = () => {}
): Promise<Unlinking<H>> => {
  // A Host no longer linked has nothing to revoke; never forget the keys over it.
  if (!linked.current().some((host) => targets.has(host.hostId)))
    return { stillTrusting: [], none: false, revoked: new Set() };

  const issued = linked.generation();
  // A Host that revoked this iPhone already is not asked again: its write is what failed.
  const already = new Set([...targets].filter((id) => linked.revokedUnwritten().has(id)));
  const ask = new Set([...targets].filter((id) => !already.has(id)));

  const answeredLate = (hostId: string) => {
    const late = new Set([hostId]);

    // A refused write puts the Host back as revoked, for the next Unlink or launch to finish.
    linked.drop(late, issued).then(
      (none) => onLate({ none, revoked: late }),
      () => undefined
    );
  };

  const asked =
    ask.size === 0
      ? { revoked: new Set<string>(), stillTrusting: [] }
      : await revoke(linked.current(), connections, ask, undefined, answeredLate);

  const revoked = new Set([...already, ...asked.revoked]);
  const { stillTrusting } = asked;
  const none = await linked.drop(revoked, issued);

  return { stillTrusting, none, revoked };
};
