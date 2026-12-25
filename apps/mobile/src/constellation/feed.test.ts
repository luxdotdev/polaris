import { expect, test } from "bun:test";
import { feedEnd, feedValue } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import {
  ConstellationShown,
  type ConstellationWatch,
  constellationShownOf,
  type Followed,
  type FeedInput,
  shownConnection,
  watchOpen,
  watchStart,
} from "./feed.ts";
import { initialFeed } from "./feed/index.ts";
import { sourceNamed } from "./follow.testing.ts";

const A: FeedInput = { hostId: "mac", constellationId: "A", epoch: 1 };

const followedA: Followed = {
  source: sourceNamed("A"),
  lead: null,
  ledger: initialFeed.ledger,
  asOf: null,
  behind: false,
};

/** A's watch after what its subscription saw. */
const watchOf = (seen: "nothing" | "value" | "refused" | "value, refused"): ConstellationWatch => {
  const w = watchOpen(watchStart(A), A);
  const valued = seen.startsWith("value") ? { ...w, feed: feedValue(w.feed, followedA) } : w;

  return seen.endsWith("refused")
    ? { ...valued, feed: feedEnd(valued.feed, "This constellation was archived") }
    : valued;
};

// With A followed and B open, none of A shows (17-8).
test("each state is shown exactly when its inputs say so", () => {
  forEveryCombination(
    {
      seen: ["nothing", "value", "refused", "value, refused"],
      opened: ["A", "B"],
      epoch: [1, 2],
      connection: ["connected", "reconnecting", "offline", "needs-attention"],
    },
    ({ seen, opened, epoch, connection }) => {
      const shown = constellationShownOf(
        watchOf(seen),
        { hostId: "mac", constellationId: opened, epoch },
        connection
      );

      const ofA = opened === "A";
      const hasValue = ofA && seen.startsWith("value");
      // A refusal belongs to its subscription; a new epoch asks again.
      const refused = ofA && epoch === 1 && seen.endsWith("refused");
      const away = connection !== "connected";

      expect(ConstellationShown.$is("Live")(shown)).toBe(hasValue && (away || !refused));
      expect(ConstellationShown.$is("Refused")(shown)).toBe(!away && refused);
      expect(ConstellationShown.$is("Waiting")(shown)).toBe(away && !hasValue);
      expect(ConstellationShown.$is("Loading")(shown)).toBe(!away && !hasValue && !refused);

      if (ConstellationShown.$is("Live")(shown)) {
        expect(shown.followed).toBe(followedA);
        expect(shown.stale !== null).toBe(away);
      }
    }
  );
});

test.each([
  ["offline", "vega-studio offline"],
  ["needs-attention", "vega-studio needs attention"],
  ["reconnecting", "vega-studio reconnecting"],
] as const)(
  "the Duo Output says why while the Host is %s, rather than loading for ever",
  (state, line) => {
    const shown = constellationShownOf(watchOpen(watchStart(A), A), A, state, "vega-studio.local");

    expect(shown).toEqual(ConstellationShown.Waiting({ line }));
    expect(constellationShownOf(watchOf("value"), A, state, "vega-studio.local")).toEqual(
      ConstellationShown.Live({ followed: followedA, stale: line })
    );
  }
);

test("a connected Host that never sends the first Snapshot is said to be slow (ENG-1799)", () => {
  const lineOf = (seen: "nothing" | "value", slow: boolean, name: string | null) => {
    const shown = constellationShownOf(watchOf(seen), A, "connected", name, slow);

    return ConstellationShown.$is("Loading")(shown) ? shown.line : null;
  };

  expect(lineOf("nothing", false, "vega-studio.local")).toBe("Loading the constellation…");
  expect(lineOf("nothing", true, "vega-studio.local")).toBe(
    "Still loading · vega-studio is taking longer than usual"
  );
  expect(lineOf("nothing", true, null)).toBe(
    "Still loading · the host is taking longer than usual"
  );
  expect(lineOf("value", true, "vega-studio.local")).toBeNull();
});

test("a brief reconnect stays quiet until it has held", () => {
  expect(shownConnection("reconnecting", false)).toBe("connected");
  expect(shownConnection("reconnecting", true)).toBe("reconnecting");
});

test("a graph behind its Host says so, unless the Host is away or the graph's time says more (ENG-1681)", () => {
  const w = watchOpen(watchStart(A), A);

  const staleIn = (
    asOf: string | null,
    behind: boolean,
    connection: "connected" | "offline"
  ): string | null => {
    const shown = constellationShownOf(
      { ...w, feed: feedValue(w.feed, { ...followedA, asOf, behind }) },
      A,
      connection,
      "vega-studio.local"
    );

    return ConstellationShown.$is("Live")(shown) ? shown.stale : null;
  };

  expect(staleIn(null, false, "connected")).toBeNull();
  expect(staleIn(null, true, "connected")).toBe("Updates delayed · Polaris keeps trying");
  expect(staleIn("9:41", true, "connected")).toBe("As of 9:41");
  expect(staleIn(null, true, "offline")).toBe("vega-studio offline");
});
