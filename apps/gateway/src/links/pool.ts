/**
 * The gateway's open Host links (README: The link): a link opens on the first call for its
 * Host and closes after 5 minutes without one. Calls arriving while it opens share that open.
 */
import type { RelayIdentity } from "@polaris/protocol/relay/party";
import type { Log } from "../log.ts";
import { type HostLink, type LinkEnd, type LinkTarget, openHostLink } from "./link.ts";

/** A link with no call for this long closes its relay socket. */
export const LINK_IDLE_MS = 5 * 60_000;

export interface LinkPoolOptions {
  readonly log: Log;
  /** A link to this Host completed a handshake. */
  readonly seen: (owner: LinkOwnerKey) => void;
  readonly idleMs?: number | undefined;
  /** For tests: the wait before a refused relay upgrade is dialled again. */
  readonly backoff?: ((attempt: number) => number) | undefined;
  /** The gateway key each link socket proves to the relay, if the gateway has one. */
  readonly gatewayKey?: RelayIdentity | undefined;
}

/** Which link: the person's Host, under the link's current relay address (a rotation is a new one). */
export interface LinkOwnerKey {
  readonly personId: string;
  readonly hostId: string;
  readonly linkAddress: string;
}

interface Entry {
  readonly owner: LinkOwnerKey;
  readonly link: Promise<HostLink>;
  busy: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const keyOf = (owner: LinkOwnerKey) => `${owner.personId}\0${owner.hostId}\0${owner.linkAddress}`;

export const linkPool = (options: LinkPoolOptions) => {
  const entries = new Map<string, Entry>();
  const idleMs = options.idleMs ?? LINK_IDLE_MS;

  const ended = (key: string, entry: Entry, why: LinkEnd) => {
    if (entries.get(key) === entry) entries.delete(key);

    if (entry.timer !== null) clearTimeout(entry.timer);
    options.log("gateway.link", { host: entry.owner.hostId, change: "closed", why });
  };

  const opened = (
    key: string,
    owner: LinkOwnerKey,
    target: () => Promise<LinkTarget>,
    deadline: number
  ): Entry => {
    const entry: Entry = {
      owner,
      busy: 0,
      timer: null,
      link: target()
        .then((resolved) =>
          openHostLink(resolved, deadline, (why) => ended(key, entry, why), {
            backoff: options.backoff,
            gatewayKey: options.gatewayKey,
          })
        )
        .then((link) => {
          options.log("gateway.link", {
            host: owner.hostId,
            change: "opened",
            handshakeMs: link.handshakeMs,
            handshake: link.handshake,
          });
          options.seen(owner);

          return link;
        }),
    };

    // A link that never opened is forgotten at once; the next call tries again.
    entry.link.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });

    return entry;
  };

  /**
   * Runs `run` on the Host's link, opening it first if needed (dialling until `deadline`).
   * Rejects with the open's `LinkError` when the Host can't be reached.
   */
  const use = async <A>(
    owner: LinkOwnerKey,
    target: () => Promise<LinkTarget>,
    deadline: number,
    run: (link: HostLink) => Promise<A>
  ): Promise<A> => {
    const key = keyOf(owner);
    let entry = entries.get(key);

    if (entry === undefined) {
      entry = opened(key, owner, target, deadline);
      entries.set(key, entry);
    }

    const current = entry;
    current.busy++;

    if (current.timer !== null) clearTimeout(current.timer);
    current.timer = null;

    try {
      return await run(await current.link);
    } finally {
      current.busy--;

      if (current.busy === 0 && entries.get(key) === current)
        current.timer = setTimeout(() => {
          if (current.busy === 0) void current.link.then((link) => link.close("idle"));
        }, idleMs);
    }
  };

  const closeWhere = (match: (owner: LinkOwnerKey) => boolean, why: LinkEnd) => {
    for (const [key, entry] of entries)
      if (match(entry.owner)) {
        entries.delete(key);

        if (entry.timer !== null) clearTimeout(entry.timer);
        void entry.link.then(
          (link) => link.close(why),
          () => {}
        );
      }
  };

  return {
    use,
    /** Closes every link to this Host: it was unregistered or its link keys were rotated. */
    forget: (personId: string, hostId: string) =>
      closeWhere((owner) => owner.personId === personId && owner.hostId === hostId, "error"),
    closeAll: () => closeWhere(() => true, "error"),
    /** How many links are open or opening. */
    get size() {
      return entries.size;
    },
  };
};

export type LinkPool = ReturnType<typeof linkPool>;
