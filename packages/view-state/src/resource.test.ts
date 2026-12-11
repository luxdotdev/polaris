import { describe, expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { Option } from "effect";
import {
  feedEnd,
  feedStart,
  type FeedState,
  feedValue,
  resourceOf,
  ResourceView,
} from "./resource.ts";
import { forEveryCombination } from "./enumerate.testing.ts";

type Feed = FeedState<ReadonlyArray<string>, string>;

const start: Feed = feedStart();

/** Every way a watch can stand: nothing, a value, an end, or both, in either order. */
const FEEDS = {
  opened: start,
  "items: a": feedValue(start, ["a"]),
  "items: none": feedValue(start, []),
  "ended clean": feedEnd(start, null),
  "ended with error": feedEnd(start, "boom"),
  "a, then ended clean": feedEnd(feedValue(start, ["a"]), null),
  "a, then ended with error": feedEnd(feedValue(start, ["a"]), "boom"),
  "error, then b": feedValue(feedEnd(start, "boom"), ["b"]),
} satisfies Record<string, Feed>;

type FeedName = keyof typeof FEEDS;

// SAFETY: Object.keys of a literal object lists exactly its own keys.
const FEED_NAMES = Object.keys(FEEDS) as ReadonlyArray<FeedName>;

const CONNECTIONS: ReadonlyArray<ConnectionState | undefined> = [
  "connected",
  "reconnecting",
  "needs-attention",
  "offline",
  undefined,
];

const DOMAINS = {
  feed: FEED_NAMES,
  connection: CONNECTIONS,
  emptyCounts: [false, true],
};

const resolve = (c: {
  feed: FeedName;
  connection: ConnectionState | undefined;
  emptyCounts: boolean;
}) => {
  const feed: Feed = FEEDS[c.feed];

  return {
    feed,
    view: resourceOf(feed, c.connection, c.emptyCounts ? { isEmpty: (v) => v.length === 0 } : {}),
  };
};

describe("resourceOf, over every feed, Connection State and emptiness rule", () => {
  test("Away exactly when the Host is not connected, whatever the feed did", () => {
    forEveryCombination(DOMAINS, (c) => {
      expect(ResourceView.$is("Away")(resolve(c).view)).toBe(c.connection !== "connected");
    });
  });

  test("Loading only while connected and nothing has arrived or ended", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { feed, view } = resolve(c);
      const silent = Option.isNone(feed.value) && Option.isNone(feed.end);

      expect(ResourceView.$is("Loading")(view)).toBe(c.connection === "connected" && silent);
    });
  });

  test("what the feed had is never lost: it shows, or rides along as `last`", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { feed, view } = resolve(c);

      const kept = ResourceView.$match(view, {
        Loading: () => Option.none(),
        Ready: ({ value }) => Option.some(value),
        Empty: () => feed.value,
        Failed: ({ last }) => last,
        Away: ({ last }) => last,
      });

      expect(kept).toEqual(feed.value);
    });
  });

  test("Failed only for an error end while connected; a later item clears it", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { view } = resolve(c);
      const erroredLast = c.feed === "ended with error" || c.feed === "a, then ended with error";

      expect(ResourceView.$is("Failed")(view)).toBe(c.connection === "connected" && erroredLast);
    });
  });

  test("an empty value is Empty only under an emptiness rule", () => {
    expect(
      resolve({ feed: "items: none", connection: "connected", emptyCounts: false }).view._tag
    ).toBe("Ready");
    expect(
      resolve({ feed: "items: none", connection: "connected", emptyCounts: true }).view._tag
    ).toBe("Empty");
  });
});

describe("a watch that ends while the Host is away (15-7)", () => {
  test("shows the Host away, not a blank panel, and loads again on the next epoch", () => {
    const ended = feedEnd<ReadonlyArray<string>, string>(feedStart(), "connection closed");

    expect(resourceOf(ended, "reconnecting")._tag).toBe("Away");
    expect(resourceOf(feedStart(), "connected")._tag).toBe("Loading");
  });
});
