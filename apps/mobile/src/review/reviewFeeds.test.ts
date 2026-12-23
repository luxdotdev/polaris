import { afterEach, expect, test } from "bun:test";
import type { ClientBlobs, DaemonClient } from "@polaris/client/rpc";
import type { ConnectionState, HostInfo, RiskSummary, Share } from "@polaris/protocol";
import { resourceOf } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Effect, Option, Stream } from "effect";
import { session, turn } from "../thread/daemon.testing.ts";
import type { LiveHost } from "../runtime/hostConnection.ts";
import { DIFF_BROKE, RISK_BROKE, RISK_ENDED } from "./copy.ts";
import { parsePatch } from "./patch.ts";
import { summary } from "./review.testing.ts";
import { createReviewFeeds, loadedOf, type ReviewFeeds } from "./reviewFeeds.ts";
import type { TurnDiff } from "./turnDiff.ts";

const live = (epoch: number, shares: ReadonlyArray<Share> = []): LiveHost => ({
  epoch,
  // SAFETY: the fake loaders below never call the client or the blobs.
  client: {} as DaemonClient,
  // SAFETY: as above.
  blobs: {} as ClientBlobs,
  // SAFETY: nothing here reads the Host's info.
  host: {} as HostInfo,
  capabilities: [],
  shares,
});

/** A one-file diff of `name`, parsed as the app parses `git.diff`'s patch. */
const files = (name: string): TurnDiff => ({
  others: null,
  files: parsePatch(
    `diff --git a/${name} b/${name}
--- a/${name}
+++ b/${name}
@@ -1 +1,2 @@
 x
+y
`
  ).map((diff) => ({ diff, added: 1, removed: 0 })),
});

type Answer<A> = PromiseWithResolvers<A>;

type RiskStream = Stream.Stream<RiskSummary, { message: string }>;

/** Loaders that answer when the test says, counting each call. */
const fakeLoaders = () => {
  const diffs: Array<Answer<Effect.Effect<TurnDiff, { message: string }>>> = [];
  // Each watch: its first answer, then how it ends.
  const risks: Array<{ first: Answer<RiskStream>; end: Answer<RiskStream>; opened: boolean }> = [];

  const loaders = {
    diff: () => {
      const answer = Promise.withResolvers<Effect.Effect<TurnDiff, { message: string }>>();
      diffs.push(answer);

      return Effect.flatten(Effect.promise(() => answer.promise));
    },
    risk: () => {
      const watch = {
        first: Promise.withResolvers<RiskStream>(),
        end: Promise.withResolvers<RiskStream>(),
        opened: false,
      };

      risks.push(watch);

      return Stream.unwrap(Effect.promise(() => watch.first.promise));
    },
  };

  const diffReady = (i: number, value: TurnDiff) => diffs[i]?.resolve(Effect.succeed(value));
  const diffFails = (i: number, message: string) => diffs[i]?.resolve(Effect.fail({ message }));
  const diffDies = (i: number) => diffs[i]?.resolve(Effect.die(new Error("patch parser threw")));

  // The watch stays open after a summary, as `review.watchRiskSummary` does.
  const riskReady = (i: number, value: RiskSummary) => {
    const watch = risks[i];

    if (watch === undefined) return;
    watch.opened = true;
    watch.first.resolve(
      Stream.concat(Stream.make(value), Stream.unwrap(Effect.promise(() => watch.end.promise)))
    );
  };

  const riskEnds = (i: number, message: string) => {
    const watch = risks[i];

    (watch?.opened === true ? watch.end : watch?.first)?.resolve(Stream.fail({ message }));
  };

  /** The watch closes, cleanly or with a defect, before its first summary. */
  const riskCloses = (i: number, how: "cleanly" | "defect") =>
    risks[i]?.first.resolve(how === "cleanly" ? Stream.empty : Stream.die(new Error("decode")));

  return { loaders, diffs, risks, diffReady, diffFails, diffDies, riskReady, riskEnds, riskCloses };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ended = turn(0, { checkpointAfter: "c-1" });

const opened: ReviewFeeds[] = [];

const open = () => {
  const fake = fakeLoaders();
  const feeds = createReviewFeeds(fake.loaders);
  opened.push(feeds);

  const sync = (host: LiveHost | null, connection: ConnectionState, reviewed = ended) =>
    feeds.sync({ live: host, connection, session: session(), turn: reviewed });

  return { ...fake, feeds, sync };
};

afterEach(() => {
  for (const feeds of opened.splice(0)) feeds.dispose();
});

const loadedOnce = async () => {
  const review = open();
  const first = live(1);
  const diff = files("serve.ts");
  const risk = summary("completed");

  review.sync(first, "connected");
  review.diffReady(0, diff);
  review.riskReady(0, risk);
  await settle();

  expect(review.feeds.get()).toEqual({
    diff: { kind: "ready", value: diff },
    risk: { kind: "ready", value: risk },
  });

  return { ...review, first, diff, risk };
};

test("a Teammate's statement refresh (same epoch, new live) keeps the loaded Review and loads nothing again", async () => {
  const review = await loadedOnce();

  review.sync({ ...review.first, shares: [] }, "connected");
  await settle();

  expect(review.feeds.get().diff).toEqual({ kind: "ready", value: review.diff });
  expect(review.feeds.get().risk).toEqual({ kind: "ready", value: review.risk });
  expect([review.diffs.length, review.risks.length]).toEqual([1, 1]);
});

test("a reconnect keeps the open file's diff on screen throughout and fetches it no more", async () => {
  const review = await loadedOnce();

  review.sync(null, "reconnecting");
  await settle();
  expect(review.feeds.get().diff).toEqual({ kind: "ready", value: review.diff });

  review.sync(live(2), "connected");
  await settle();
  expect(review.feeds.get().diff).toEqual({ kind: "ready", value: review.diff });
  expect(review.diffs.length).toBe(1);
});

test("a reconnect keeps the last Risk Summary until the new watch answers", async () => {
  const review = await loadedOnce();

  review.sync(null, "reconnecting");
  review.sync(live(2), "connected");
  await settle();
  expect(review.feeds.get().risk).toEqual({ kind: "ready", value: review.risk });
  expect(review.risks.length).toBe(2);

  const newer = summary("completed", [], "after the reconnect");
  review.riskReady(1, newer);
  await settle();
  expect(review.feeds.get().risk).toEqual({ kind: "ready", value: newer });
});

test("a watch that dies with the connection reads as the last summary, never as failed", async () => {
  const review = await loadedOnce();

  review.riskEnds(0, "connection lost");
  await settle();
  // Until the connection is known to be gone, the end is the watch's own.
  expect(review.feeds.get().risk).toEqual({ kind: "failed", message: "connection lost" });
  review.sync(null, "reconnecting");
  expect(review.feeds.get().risk).toEqual({ kind: "ready", value: review.risk });
});

test("a diff that failed loads again on the next connection", async () => {
  const review = open();

  review.sync(live(1), "connected");
  review.diffFails(0, "git.diff timed out");
  await settle();
  expect(review.feeds.get().diff).toEqual({ kind: "failed", message: "git.diff timed out" });

  review.sync(null, "reconnecting");
  review.sync(live(2), "connected");
  expect(review.feeds.get().diff).toEqual({ kind: "loading" });

  const diff = files("serve.ts");
  review.diffReady(1, diff);
  await settle();
  expect(review.feeds.get().diff).toEqual({ kind: "ready", value: diff });
});

test("another Turn never shows the previous Turn's diff or summary", async () => {
  const review = await loadedOnce();
  const working = turn(1, { status: "working" });

  review.sync(review.first, "connected", working);
  expect(review.feeds.get()).toEqual({ diff: { kind: "loading" }, risk: { kind: "loading" } });

  review.sync(review.first, "connected", turn(1, { checkpointAfter: "c-2" }));
  expect(review.feeds.get()).toEqual({ diff: { kind: "loading" }, risk: { kind: "loading" } });
  expect([review.diffs.length, review.risks.length]).toEqual([2, 2]);
});

test("a diff that answers after its Turn was left is dropped", async () => {
  const review = open();
  const [left, shown] = [files("old.ts"), files("new.ts")];
  const seen: Array<ReturnType<typeof review.feeds.get>["diff"]> = [];

  review.feeds.subscribe(() => seen.push(review.feeds.get().diff));
  review.sync(live(1), "connected");
  review.sync(live(1), "connected", turn(1, { checkpointAfter: "c-2" }));
  // Answered first, so it would have landed before the one that shows.
  review.diffReady(0, left);
  review.diffReady(1, shown);
  await settle();

  expect(review.feeds.get().diff).toEqual({ kind: "ready", value: shown });
  expect(seen).not.toContainEqual({ kind: "ready", value: left });
});

test("a diff load that dies with a defect settles as failed, never loading", async () => {
  const review = open();

  review.sync(live(1), "connected");
  review.diffDies(0);
  await settle();

  expect(review.feeds.get().diff).toEqual({ kind: "failed", message: DIFF_BROKE });
});

test.each([
  ["cleanly", RISK_ENDED],
  ["defect", RISK_BROKE],
] as const)(
  "a risk watch that closes (%s) before its first summary settles, never loading",
  async (how, message) => {
    const review = open();

    review.sync(live(1), "connected");
    review.riskCloses(0, how);
    await settle();

    expect(review.feeds.get().risk).toEqual({ kind: "failed", message });
  }
);

test("a Review never reads failed while its Host is away, and keeps any value it had", () => {
  forEveryCombination(
    {
      value: [Option.none(), Option.some(1)],
      end: [Option.none(), Option.some(Option.none()), Option.some(Option.some("watch ended"))],
      connection: ["connected", "reconnecting", "offline", "needs-attention"],
    },
    ({ value, end, connection }) => {
      const shown = loadedOf(resourceOf({ value, end }, connection), "ended");
      const failed = Option.isSome(Option.flatten(end));
      const endedEmpty = Option.isSome(end) && Option.isNone(value);

      if (connection === "connected" && (failed || endedEmpty)) expect(shown.kind).toBe("failed");
      else expect(shown.kind).toBe(Option.isSome(value) ? "ready" : "loading");
    }
  );
});
