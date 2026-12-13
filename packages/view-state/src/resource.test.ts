import { describe, expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { Option } from "effect";
import {
  awayOf,
  feedEnd,
  feedReopen,
  feedStart,
  type FeedState,
  feedValue,
  RefusableView,
  refusableOf,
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
        Empty: () => Option.none(),
        Failed: ({ last }) => last,
        Away: ({ last }) => last,
      });

      const emptied = ResourceView.$is("Empty")(view);

      expect(emptied ? feed.value : kept).toEqual(feed.value);

      if (emptied) expect(Option.getOrElse(feed.value, () => [])).toEqual([]);
    });
  });

  test("Away carries the Host's Connection State; no state yet reads as offline", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { view } = resolve(c);

      if (ResourceView.$is("Away")(view))
        expect<string>(view.connection).toBe(c.connection ?? "offline");
    });
  });

  test("Failed carries the error the watch ended with", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { view } = resolve(c);

      if (ResourceView.$is("Failed")(view)) expect(view.error).toBe("boom");
    });
  });

  test("Failed only for an error end while connected; a later item clears it", () => {
    forEveryCombination(DOMAINS, (c) => {
      const { view } = resolve(c);
      const erroredLast = c.feed === "ended with error" || c.feed === "a, then ended with error";

      expect(ResourceView.$is("Failed")(view)).toBe(c.connection === "connected" && erroredLast);
    });
  });

  test.each([
    [false, "Ready"],
    [true, "Empty"],
  ] as const)("an empty value under emptiness rule %p is %s", (emptyCounts, tag) => {
    expect(resolve({ feed: "items: none", connection: "connected", emptyCounts }).view._tag).toBe(
      tag
    );
  });
});

describe("a Host with no Connection State yet (08-2)", () => {
  const UNKNOWN: ReadonlyArray<ConnectionState | undefined> = [...CONNECTIONS];

  test("awayOf is null exactly when the state, or the unknown rule standing in for it, is connected", () => {
    forEveryCombination({ connection: CONNECTIONS, unknown: UNKNOWN }, (c) => {
      const state = c.connection ?? c.unknown ?? "offline";

      expect(awayOf(c.connection, c.unknown)).toBe(state === "connected" ? null : state);
    });
  });

  test("resourceOf reads an unknown Host by `unknownHost`, and a known one as it is", () => {
    forEveryCombination({ ...DOMAINS, unknown: UNKNOWN }, (c) => {
      const feed = FEEDS[c.feed];
      const empty = c.emptyCounts ? { isEmpty: (v: ReadonlyArray<string>) => v.length === 0 } : {};
      const options = c.unknown === undefined ? empty : { ...empty, unknownHost: c.unknown };

      expect(resourceOf(feed, c.connection, options)).toEqual(
        resourceOf(feed, c.connection ?? c.unknown ?? "offline", empty)
      );
    });
  });
});

describe("a reconnect (15-7)", () => {
  // The previous epoch's watch ended with an error while the Host was away, after a value.
  const lastEpoch = feedEnd(feedValue(start, ["a"]), "connection closed");
  const tagOf = (feed: Feed) => resourceOf(feed, "connected")._tag;

  test("goes Away{last} → Ready{last} → Ready, never Failed nor Loading", () => {
    const reopened = feedReopen(lastEpoch);

    const views = [
      resourceOf(lastEpoch, "reconnecting"),
      resourceOf(reopened, "connected"),
      resourceOf(feedValue(reopened, ["a", "b"]), "connected"),
    ];

    expect(views).toEqual([
      ResourceView.Away({ connection: "reconnecting", last: Option.some(["a"]) }),
      ResourceView.Ready({ value: ["a"] }),
      ResourceView.Ready({ value: ["a", "b"] }),
    ]);
  });

  test("a reopen with nothing seen yet is Loading", () => {
    expect(tagOf(feedReopen(feedEnd(start, "connection closed")))).toBe("Loading");
  });
});

describe("refusableOf: a refused feed (18-2, 06-7) is told apart from a failed one", () => {
  const REFUSABLE = {
    ...FEEDS,
    refused: feedEnd(start, "unsupported"),
    "a, then refused": feedEnd(feedValue(start, ["a"]), "unsupported"),
  } satisfies Record<string, Feed>;

  const domains = {
    // SAFETY: Object.keys of a literal object lists exactly its own keys.
    feed: Object.keys(REFUSABLE) as ReadonlyArray<keyof typeof REFUSABLE>,
    connection: CONNECTIONS,
  };

  const viewOf = (c: { feed: keyof typeof REFUSABLE; connection: ConnectionState | undefined }) =>
    refusableOf(REFUSABLE[c.feed], c.connection, { isRefusal: (e) => e === "unsupported" });

  const endedWith = (feed: Feed) => Option.getOrNull(Option.flatten(feed.end));

  test("Refused exactly when connected and the feed's last word was a refusal", () => {
    forEveryCombination(domains, (c) => {
      const refused =
        c.connection === "connected" && endedWith(REFUSABLE[c.feed]) === "unsupported";

      expect(RefusableView.$is("Refused")(viewOf(c))).toBe(refused);
    });
  });

  test("Failed exactly when connected and the feed ended with an error a retry may fix", () => {
    forEveryCombination(domains, (c) => {
      const failed = c.connection === "connected" && endedWith(REFUSABLE[c.feed]) === "boom";

      expect(RefusableView.$is("Failed")(viewOf(c))).toBe(failed);
    });
  });

  test("every other combination reads as resourceOf does, and a refusal keeps what it had", () => {
    forEveryCombination(domains, (c) => {
      const feed = REFUSABLE[c.feed];
      const view = viewOf(c);

      if (RefusableView.$is("Refused")(view))
        expect([view.error, view.last]).toEqual(["unsupported", feed.value]);
      else expect(view).toEqual(resourceOf(feed, c.connection));
    });
  });

  test("an empty value reads Empty under the caller's rule, as in resourceOf", () => {
    const isEmpty = (value: ReadonlyArray<string>) => value.length === 0;
    const isRefusal = (e: string) => e === "unsupported";

    expect([
      refusableOf(feedEnd(feedValue(start, []), null), "connected", { isRefusal, isEmpty })._tag,
      refusableOf(feedEnd(feedValue(start, []), null), "connected", { isRefusal })._tag,
    ]).toEqual(["Empty", "Ready"]);
  });
});
