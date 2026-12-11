import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { snapshot, turn } from "./daemon.testing.ts";
import { applySessionItem } from "./fold.ts";
import {
  MissingView,
  ThreadLine,
  ThreadView,
  type ThreadViewInput,
  threadViewOf,
} from "./threadView.ts";

const FOLD = applySessionItem(null, snapshot([{ turn: turn(0) }]));

if (FOLD === null) throw new Error("a Snapshot always folds");

const STOPPED = "This session's feed stopped";

const DOMAINS = {
  linked: [false, true],
  snapshot: [false, true],
  failure: [null, STOPPED],
  slow: [false, true],
  away: [false, true],
} as const;

const viewOf = ({
  snapshot: seen,
  ...input
}: { readonly snapshot: boolean } & Omit<ThreadViewInput, "fold">) =>
  threadViewOf({ ...input, fold: seen ? FOLD : null });

const tagOf = (view: ThreadView) =>
  ThreadView.$match(view, {
    Missing: ({ why }) => why._tag,
    Thread: ({ line }) => `Thread/${line._tag}`,
  });

describe("the thread screen, by Host, controller, feed and grace timers", () => {
  test("a feed that stops after its Snapshot says so over the transcript (20-5)", () => {
    forEveryCombination(DOMAINS, (input) => {
      const tag = tagOf(viewOf(input));

      if (input.linked && input.snapshot && input.failure !== null && !input.away)
        expect(tag).toBe("Thread/Stopped");
    });
  });

  test("a thread opened while its Host is away offers Retry now, not a bare Connecting… (20-5)", () => {
    forEveryCombination(DOMAINS, (input) => {
      const tag = tagOf(viewOf(input));

      if (input.linked && input.away)
        expect(tag).toBe(input.snapshot ? "Thread/Reconnecting" : "Reconnecting");
    });
  });

  test("a transcript always shows once its Snapshot arrived, whatever happened since", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = viewOf(input);

      if (!input.linked) expect(view).toEqual(ThreadView.Missing({ why: MissingView.Unlinked() }));
      else if (input.snapshot) expect(tagOf(view).startsWith("Thread/")).toBe(true);
      else if (!input.away)
        expect(tagOf(view)).toBe(
          input.failure !== null ? "Failed" : input.slow ? "Connecting" : "Opening"
        );
    });
  });

  test("a live thread with nothing wrong carries the fold it was given", () => {
    expect(
      threadViewOf({ linked: true, fold: FOLD, failure: null, slow: false, away: false })
    ).toEqual(ThreadView.Thread({ fold: FOLD, line: ThreadLine.Live() }));
  });
});
