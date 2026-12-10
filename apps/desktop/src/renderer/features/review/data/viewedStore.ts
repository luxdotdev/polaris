/**
 * Viewed marks in the renderer. An Agent Session's live in this window's `localStorage`
 * (`model/viewed.ts`: per subject, reset when a file's diff changes); a pull request's are
 * GitHub's, set through `github.files.setViewed`, with the click shown at once and undone
 * if GitHub refuses.
 */
import { Option, Schema } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { polaris } from "../../bridge.ts";
import { emptyBook, setViewed, type ViewedBook } from "../model/viewed.ts";

const KEY = "polaris.review.viewed.v1";

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      subjects: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String)),
      order: Schema.Array(Schema.String),
    })
  )
);

const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const read = (): ViewedBook => {
  try {
    const raw = storage()?.getItem(KEY) ?? null;

    return raw === null ? emptyBook : Option.getOrElse(decode(raw), () => emptyBook);
  } catch {
    return emptyBook;
  }
};

export interface ViewedState {
  readonly book: ViewedBook;
  /** Pull request clicks GitHub hasn't confirmed yet, by `pullId\u0000path`. */
  readonly pending: ReadonlyMap<string, boolean>;
}

export const viewedStore = createStore<ViewedState>(() => ({ book: read(), pending: new Map() }));

export const useViewed = <A>(select: (state: ViewedState) => A): A => useStore(viewedStore, select);

export const pendingKey = (pullId: string, path: string) => `${pullId}\u0000${path}`;

/** Marks an Agent Session's file; `fingerprint` null clears it. */
export const markLocal = (subject: string, file: string, fingerprint: string | null) => {
  const book = setViewed(viewedStore.getState().book, subject, file, fingerprint);

  viewedStore.setState({ book });

  try {
    storage()?.setItem(KEY, JSON.stringify(book));
  } catch {
    // Storage full or off: the mark lasts for this launch.
  }
};

const withPending = (key: string, viewed: boolean | null) => {
  const pending = new Map(viewedStore.getState().pending);

  if (viewed === null) pending.delete(key);
  else pending.set(key, viewed);

  viewedStore.setState({ pending });
};

export interface PullFileRef {
  readonly pull: {
    readonly repo: { readonly owner: string; readonly name: string };
    readonly number: number;
  };
  readonly pullId: string;
  readonly path: string;
}

/** Per pending key: the latest click's number and how many clicks GitHub hasn't answered. */
const clicks = new Map<string, { latest: number; inFlight: number }>();

let clickCount = 0;

/** Per pending key: the detail revision main had stamped when GitHub took its latest mark. */
const acked = new Map<string, number>();

const forget = (key: string) => {
  acked.delete(key);
  withPending(key, null);
};

/** Marks a pull request's file on GitHub; resolves false (and undoes the click) on refusal. */
export const markPull = async ({ pull, pullId, path }: PullFileRef, viewed: boolean) => {
  const key = pendingKey(pullId, path);
  const click = ++clickCount;
  const entry = clicks.get(key) ?? { latest: click, inFlight: 0 };

  entry.latest = click;
  entry.inFlight += 1;
  clicks.set(key, entry);
  withPending(key, viewed);

  try {
    const result = await polaris().request("github.files.setViewed", {
      pull,
      pullId,
      path,
      viewed,
    });

    if (result.ok) acked.set(key, Math.max(acked.get(key) ?? 0, result.value.revision));
    // A refused click is undone only while it's the latest; a later click keeps its mark.
    else if (entry.latest === click) forget(key);

    return result.ok;
  } finally {
    entry.inFlight -= 1;

    if (entry.inFlight === 0 && clicks.get(key) === entry) clicks.delete(key);
  }
};

/**
 * A `github.pull.detail` stamped `revision`: clicks it agrees with are settled, if it was fetched
 * after GitHub took them. A file with a click still in flight stays pending.
 */
export const settlePull = (pullId: string, revision: number, remote: (path: string) => boolean) => {
  const prefix = `${pullId}\u0000`;
  const before = viewedStore.getState().pending;

  const settles = (key: string, viewed: boolean) =>
    key.startsWith(prefix) &&
    clicks.get(key) === undefined &&
    revision > (acked.get(key) ?? Number.NEGATIVE_INFINITY) &&
    remote(key.slice(prefix.length)) === viewed;

  const pending = new Map([...before].filter(([key, viewed]) => !settles(key, viewed)));

  for (const key of before.keys()) if (!pending.has(key)) acked.delete(key);

  if (pending.size !== before.size) viewedStore.setState({ pending });
};
