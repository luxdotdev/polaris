/**
 * Sites' favicons for the sources pill, kept on disk under the app's data (ADR 0169). A site is
 * asked once however many rows want it, a few sites at a time, and not again while its answer
 * holds: an icon for a month, no icon for a week, no answer for ten minutes.
 */
import { Option, Schema } from "effect";
import { Favicon } from "../../shared/faviconContract.ts";
import { isPublicName } from "./address.ts";

const MINUTE = 60_000;

const DAY = 24 * 60 * MINUTE;

export interface FaviconLimits {
  /** Sites asked at once. */
  readonly active: number;
  /** Sites kept, icons or not, and the characters their icons take. */
  readonly entries: number;
  readonly size: number;
  readonly iconMs: number;
  readonly noIconMs: number;
  readonly unreachableMs: number;
}

export const FAVICON_LIMITS: FaviconLimits = {
  active: 4,
  entries: 400,
  size: 1_500_000,
  iconMs: 30 * DAY,
  noIconMs: 7 * DAY,
  unreachableMs: 10 * MINUTE,
};

/** One text file; `read` answers null when there is none. */
export interface FaviconFile {
  readonly read: () => Promise<string | null>;
  readonly write: (text: string) => Promise<void>;
}

export interface FaviconOptions {
  /** Null where no network may be used: kept icons still show. */
  readonly ask: ((host: string) => Promise<Favicon | null>) | null;
  readonly file: FaviconFile;
  readonly now?: () => number;
  readonly limits?: FaviconLimits;
}

export interface Favicons {
  /** Never rejects; null is a site without an icon, for any reason. */
  readonly get: (host: string) => Promise<Favicon | null>;
  /** Resolves once what is known now is on disk, or its write failed. */
  readonly settled: () => Promise<void>;
}

const Entry = Schema.Struct({
  host: Schema.String,
  at: Schema.Number,
  icon: Schema.NullOr(Favicon),
});

type Entry = typeof Entry.Type;

const Kept = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), sites: Schema.Array(Entry) })
);

const decode = Schema.decodeUnknownOption(Kept);

const encode = Schema.encodeSync(Kept);

/** Runs at most `most` at once, the rest in the order they came. */
const turnstile = (most: number) => {
  let active = 0;
  const waiting: Array<() => void> = [];

  return {
    run: async <A>(work: () => Promise<A>): Promise<A> => {
      if (active < most) active++;
      else await new Promise<void>((go) => waiting.push(go));

      try {
        return await work();
      } finally {
        // The next in line takes this place, so `active` doesn't dip in between.
        const next = waiting.shift();

        if (next === undefined) active--;
        else next();
      }
    },
  };
};

const sizeOf = ({ icon }: Entry) => icon?.src.length ?? 0;

export const createFavicons = ({
  ask,
  file,
  now = Date.now,
  limits = FAVICON_LIMITS,
}: FaviconOptions): Favicons => {
  /** Least recently used first. */
  const kept = new Map<string, Entry>();
  const unreachable = new Map<string, number>();
  const asking = new Map<string, Promise<Favicon | null>>();
  const gate = turnstile(limits.active);

  let size = 0;
  let dirty = false;
  let writing: Promise<void> | null = null;

  const drop = (host: string) => {
    const entry = kept.get(host);

    if (entry === undefined) return;
    size -= sizeOf(entry);
    kept.delete(host);
  };

  const keep = (entry: Entry) => {
    drop(entry.host);
    kept.set(entry.host, entry);
    size += sizeOf(entry);

    for (const host of kept.keys()) {
      if (kept.size <= limits.entries && size <= limits.size) return;
      drop(host);
    }
  };

  const holds = (at: number, ms: number) => at <= now() && now() - at < ms;

  const fresh = ({ at, icon }: Entry) => holds(at, icon === null ? limits.noIconMs : limits.iconMs);

  const load = async () => {
    const text = await file.read().catch(() => null);

    for (const entry of Option.match(decode(text), {
      onNone: () => [],
      onSome: ({ sites }) => sites,
    }))
      if (fresh(entry) && isPublicName(entry.host)) keep(entry);
  };

  let loading: Promise<void> | null = null;

  const write = async () => {
    try {
      while (dirty) {
        dirty = false;
        await file.write(encode({ version: 1, sites: [...kept.values()] })).catch(() => undefined);
      }
    } finally {
      writing = null;
    }
  };

  const missed = (host: string) => {
    unreachable.delete(host);
    unreachable.set(host, now());

    const [oldest] = unreachable.keys();

    if (unreachable.size > limits.entries && oldest !== undefined) unreachable.delete(oldest);
  };

  const askSite = async (host: string, site: NonNullable<typeof ask>) => {
    try {
      const icon = await gate.run(() => site(host));

      unreachable.delete(host);
      keep({ host, at: now(), icon });
      dirty = true;

      return icon;
    } catch {
      missed(host);

      return null;
    } finally {
      asking.delete(host);

      // A burst of sites is one write, once the last of them has answered.
      if (dirty && asking.size === 0) writing ??= write();
    }
  };

  /** The answer that still holds, or undefined when the site has to be asked. */
  const known = (host: string): Favicon | null | undefined => {
    const entry = kept.get(host);

    if (entry !== undefined && fresh(entry)) {
      kept.delete(host);
      kept.set(host, entry);

      return entry.icon;
    }

    return holds(unreachable.get(host) ?? -Infinity, limits.unreachableMs) ? null : undefined;
  };

  return {
    get: async (name) => {
      const host = name.toLowerCase();

      if (!isPublicName(host)) return null;
      await (loading ??= load());
      const answer = known(host);

      if (answer !== undefined || ask === null) return answer ?? null;
      const shared = asking.get(host) ?? askSite(host, ask);

      if (!asking.has(host)) asking.set(host, shared);

      return shared;
    },
    settled: async () => {
      await writing;
    },
  };
};
