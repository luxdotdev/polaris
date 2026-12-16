import { describe, expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { feedEnd, feedStart, feedValue, type FeedState } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { session } from "../../home/fixtures.testing.ts";
import type { SessionRow } from "../../home/model/home.ts";
import { finding, summary } from "../review.testing.ts";
import type { SubmissionState } from "../submissions.ts";
import {
  buildQueue,
  type QueueTurn,
  queueAcceptLabel,
  queueAcceptState,
  queueAcceptNotice,
  queueEmptyOf,
  queueItem,
  riskNote,
  turnReadOf,
} from "./queue.ts";

const row = (accepted: boolean, connection: ConnectionState): SessionRow => ({
  kind: "session",
  key: "Mac Studio/s-1",
  hostId: "Mac Studio",
  hostName: "Mac Studio",
  workspaceName: "polaris",
  session: session({ id: "s-1", turnCount: 3, acceptedThroughIndex: accepted ? 2 : 1 }),
  approval: null,
  replyPreview: null,
  since: 1,
  stale: connection !== "connected",
  connection,
});

const read: QueueTurn = {
  turnId: "s-1-t3",
  number: 3,
  files: { count: 2, added: 10, removed: 4 },
  risk: { kind: "summary", summary: summary("completed", [finding("h", "high")]) },
};

type Feed = FeedState<QueueTurn | null, string>;

/** Each way a row's read can stand, as `useQueueTurns` folds it. */
const FEEDS = {
  reading: feedStart(),
  read: feedValue(feedStart(), read),
  readThenEnded: feedEnd(feedValue(feedStart(), read), null),
  watchBroke: feedEnd(feedValue(feedStart(), read), "Couldn’t read this turn"),
  readFailed: feedEnd(feedStart(), "Couldn’t read this turn"),
  noEndedTurn: feedEnd(feedValue(feedStart(), null), null),
} satisfies Readonly<Record<string, Feed>>;

const FEED_NAMES: ReadonlyArray<keyof typeof FEEDS> = [
  "reading",
  "read",
  "readThenEnded",
  "watchBroke",
  "readFailed",
  "noEndedTurn",
];

const CONNECTIONS: ReadonlyArray<ConnectionState> = [
  "connected",
  "reconnecting",
  "offline",
  "needs-attention",
];

/** What each read says while connected, before the Risk Summary can. */
const CONNECTED_NOTES = {
  reading: "reading…",
  read: null,
  readThenEnded: null,
  watchBroke: "may be out of date",
  readFailed: "couldn’t read this turn",
  noEndedTurn: null,
} satisfies Readonly<Record<keyof typeof FEEDS, string | null>>;

const itemOf = (feed: keyof typeof FEEDS, connection: ConnectionState, accepted = false) =>
  queueItem(row(accepted, connection), null, turnReadOf(FEEDS[feed], connection));

describe("a queue row's read (19-4)", () => {
  test("a row is listed exactly unless a connected read found no ended Turn", () => {
    forEveryCombination({ feed: FEED_NAMES, connection: CONNECTIONS }, ({ feed, connection }) => {
      const queue = buildQueue([itemOf(feed, connection)]);

      expect(queue.total).toBe(feed === "noEndedTurn" && connection === "connected" ? 0 : 1);
    });
  });

  test("a row that isn't read and followed says why, and never reads as a silent dimmed Accept", () => {
    forEveryCombination({ feed: FEED_NAMES, connection: CONNECTIONS }, ({ feed, connection }) => {
      const note = riskNote(itemOf(feed, connection));
      const followed = connection === "connected" && (feed === "read" || feed === "readThenEnded");

      const unlisted = feed === "noEndedTurn" && connection === "connected";

      expect(note === null).toBe(followed || unlisted);
    });
  });

  test("each read says exactly its own note, including the Host’s Connection State", () => {
    forEveryCombination({ feed: FEED_NAMES, connection: CONNECTIONS }, ({ feed, connection }) => {
      const note = riskNote(itemOf(feed, connection));

      expect({ feed, connection, note }).toEqual({
        feed,
        connection,
        note: {
          connected: CONNECTED_NOTES[feed],
          reconnecting: "Host reconnecting",
          "needs-attention": "Host needs attention",
          offline: "Host offline",
        }[connection],
      });
    });
  });

  test("a queue whose every row read no ended Turn says Nothing to review, unless a filter emptied it", () => {
    forEveryCombination(
      { feed: FEED_NAMES, connection: CONNECTIONS, filtered: [false, true] },
      ({ feed, connection, filtered }) => {
        const queue = buildQueue([itemOf(feed, connection)]);
        const dropped = feed === "noEndedTurn" && connection === "connected";

        expect(queueEmptyOf(null, queue, filtered)).toBe(dropped && !filtered ? "none" : null);
        expect(queueEmptyOf("unreachable", queue, filtered)).toBe("unreachable");
      }
    );
  });

  test("the read's last Turn stays on show when the Host goes away or the watch breaks", () => {
    expect(itemOf("watchBroke", "connected").turn).toEqual(read);
    expect(itemOf("read", "reconnecting").turn).toEqual(read);
    expect(riskNote(itemOf("readFailed", "connected"))).toBe("couldn’t read this turn");
  });
});

describe("Accept from the queue (19-4)", () => {
  test("a sent accept reads Accepted, never Accept again, before the Host's feed catches up", () => {
    forEveryCombination(
      { slot: [null, "sending", "sent", "failed"] as const, accepted: [false, true] },
      ({ slot, accepted }) => {
        const label = queueAcceptLabel(
          queueAcceptState(itemOf("read", "connected", accepted), slot)
        );

        expect(label === "Accepted").toBe(accepted || slot === "sent");
        expect(label === "Accepting…").toBe(!accepted && slot === "sending");
      }
    );
  });

  test("a failed Ask to fix never shows under Accepting… or Accepted; Accept's own failure always does", () => {
    const KINDS = [null, "sending", "sent", "failed"] as const;

    const slotOf = (kind: (typeof KINDS)[number], message: string): SubmissionState | null => {
      if (kind === "failed") return { kind, message, refused: false };

      return kind === null ? null : { kind };
    };

    forEveryCombination(
      { accept: KINDS, fix: KINDS, accepted: [false, true] },
      ({ accept, fix, accepted }) => {
        const state = queueAcceptState(itemOf("read", "connected", accepted), accept);

        const slots = new Map([
          ["accept", slotOf(accept, "accept failed")],
          ["fix", slotOf(fix, "The host isn’t connected")],
        ]);

        const notice = queueAcceptNotice(state, (slot) => slots.get(slot) ?? null, "accept", [
          "fix",
        ]);

        const settling = state.kind === "sending" || state.kind === "accepted";
        const fixShows = fix === "failed" && !settling;
        const expected = fixShows ? "The host isn’t connected" : null;

        expect({ accept, fix, accepted, notice }).toEqual({
          accept,
          fix,
          accepted,
          notice: accept === "failed" ? "accept failed" : expected,
        });
      }
    );
  });
});
