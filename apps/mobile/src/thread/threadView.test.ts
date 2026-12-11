import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { snapshot, turn } from "./daemon.testing.ts";
import { applySessionItem, type SessionFold } from "./fold.ts";
import {
  MissingView,
  STOPPED_COMPOSER,
  ThreadLine,
  ThreadView,
  type ThreadViewInput,
  threadViewOf,
} from "./threadView.ts";

const foldIn = (state: "idle" | "working" | "starting"): SessionFold => {
  const fold = applySessionItem(null, snapshot([{ turn: turn(0) }], { state }));

  if (fold === null) throw new Error("a Snapshot always folds");

  return fold;
};

const FOLD = foldIn("idle");

const STOPPED = "This session's feed stopped";

const DOMAINS = {
  linked: [false, true],
  snapshot: [false, "idle", "working", "starting"],
  failure: [null, STOPPED],
  slow: [false, true],
  away: [false, true],
} as const;

const viewOf = ({
  snapshot: seen,
  ...input
}: { readonly snapshot: false | "idle" | "working" | "starting" } & Omit<
  ThreadViewInput,
  "fold"
>) => threadViewOf({ ...input, fold: seen === false ? null : foldIn(seen) });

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
        expect(tag).toBe(input.snapshot !== false ? "Thread/Reconnecting" : "Reconnecting");
    });
  });

  test("a transcript always shows once its Snapshot arrived, whatever happened since", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = viewOf(input);

      if (!input.linked) expect(view).toEqual(ThreadView.Missing({ why: MissingView.Unlinked() }));
      else if (input.snapshot !== false) expect(tagOf(view).startsWith("Thread/")).toBe(true);
      else if (!input.away)
        expect(tagOf(view)).toBe(
          input.failure !== null ? "Failed" : input.slow ? "Connecting" : "Opening"
        );
    });
  });

  test("a live thread with nothing wrong carries the fold it was given", () => {
    expect(
      threadViewOf({ linked: true, fold: FOLD, failure: null, slow: false, away: false })
    ).toEqual(
      ThreadView.Thread({ fold: FOLD, line: ThreadLine.Live(), blocked: null, working: false })
    );
  });

  test("a stopped feed blocks the composer, saying why, and nothing else does (20-5)", () => {
    const blocked = new Set<string | null>();

    forEveryCombination(DOMAINS, (input) => {
      const view = viewOf(input);

      if (!ThreadView.$is("Thread")(view)) return;
      blocked.add(view.blocked);
      expect(view.blocked).toBe(ThreadLine.$is("Stopped")(view.line) ? STOPPED_COMPOSER : null);
    });
    expect(blocked).toEqual(new Set([STOPPED_COMPOSER, null]));
  });

  test("the header works only while a live feed says the session works (20-5)", () => {
    const working = new Set<boolean>();

    forEveryCombination(DOMAINS, (input) => {
      const view = viewOf(input);

      if (!ThreadView.$is("Thread")(view)) return;
      working.add(view.working);
      expect(view.working).toBe(
        ThreadLine.$is("Live")(view.line) &&
          (input.snapshot === "working" || input.snapshot === "starting")
      );
    });
    expect(working).toEqual(new Set([false, true]));
  });
});
