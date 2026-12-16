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
};

/** A's watch after what its subscription saw. */
const watchOf = (seen: "nothing" | "value" | "refused" | "value, refused"): ConstellationWatch => {
  const w = watchOpen(watchStart(A), A);
  const valued = seen.startsWith("value") ? { ...w, feed: feedValue(w.feed, followedA) } : w;

  return seen.endsWith("refused")
    ? { ...valued, feed: feedEnd(valued.feed, "This constellation was archived") }
    : valued;
};

test("constellation B never shows constellation A's chart, claims or lead (17-8 traced bug)", () => {
  const shown = constellationShownOf(
    watchOf("value"),
    { hostId: "mac", constellationId: "B", epoch: 1 },
    "connected"
  );

  expect(ConstellationShown.$is("Loading")(shown)).toBe(true);
});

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
  ["offline", "mac-studio offline"],
  ["needs-attention", "mac-studio needs attention"],
  ["reconnecting", "mac-studio reconnecting"],
] as const)(
  "the Duo Output says why while the Host is %s, rather than loading for ever",
  (state, line) => {
    const shown = constellationShownOf(watchOpen(watchStart(A), A), A, state, "mac-studio.local");

    expect(shown).toEqual(ConstellationShown.Waiting({ line }));
    expect(constellationShownOf(watchOf("value"), A, state, "mac-studio.local")).toEqual(
      ConstellationShown.Live({ followed: followedA, stale: line })
    );
  }
);

test("a brief reconnect stays quiet until it has held", () => {
  expect(shownConnection("reconnecting", false)).toBe("connected");
  expect(shownConnection("reconnecting", true)).toBe("reconnecting");
});
