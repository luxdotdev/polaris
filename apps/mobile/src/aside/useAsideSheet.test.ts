/** The thread's Aside, mounted over a real thread controller and a fake Host. */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Effect } from "effect";
import { mount } from "../hookHarness.testing.ts";
import { openThread, type ThreadController } from "../thread/controller.ts";
import {
  type FakeHost,
  makeFakeHost,
  sessionId,
  snapshot,
  turn,
} from "../thread/daemon.testing.ts";
import { daemonThreadSource } from "../thread/source.ts";
import { waitUntil, WAITING_TEST_MS } from "../thread/until.testing.ts";
import { SheetNotice } from "./sheetView.ts";
import { useAsideSheet } from "./useAsideSheet.ts";

setDefaultTimeout(WAITING_TEST_MS);

const ASIDES = new Set(["session.steer", "session.asides"]);

const openOn = (host: FakeHost) =>
  openThread(daemonThreadSource({ live: host.live, capabilities: ASIDES }), sessionId, {
    draftDelayMs: 10,
    hostName: "garden-pi",
  });

/** The thread screen's part of the hook: its controller, and the Host's Connection State. */
const mounted = (first: ThreadController | null) => {
  let controller = first;
  let awayLabel: string | null = null;

  const screen = mount(() =>
    useAsideSheet(controller, controller?.get().fold ?? null, {
      host: "garden-pi",
      awayLabel,
      harness: "claude",
    })
  );

  const sheet = () => {
    const { sheet: shown } = screen.current();

    if (shown === null) throw new Error("no Aside sheet");

    return shown;
  };

  return {
    current: screen.current,
    rerender: screen.rerender,
    unmount: screen.unmount,
    sheet,
    show: (next: ThreadController) => {
      controller = next;
      screen.rerender();
    },
    away: (label: string | null) => {
      awayLabel = label;
      screen.rerender();
    },
  };
};

const withThread = (run: (host: FakeHost, thread: ThreadController) => Promise<void>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost();
        const thread = openOn(host);

        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* Effect.promise(() => waitUntil(thread, (s) => s.fold !== null));
        yield* Effect.ensuring(
          Effect.promise(() => run(host, thread)),
          Effect.sync(() => thread.dispose())
        );
      })
    )
  );

/** Asks from the composer, and waits for the whole answer. */
const askAndAnswer = async (host: FakeHost, thread: ThreadController) => {
  thread.type("/btw why is the cache cold?");
  await thread.submit();
  await waitUntil(thread, (s) => s.fold?.asides[0]?.entries[0]?.status === "answering");
  await Effect.runPromise(host.answerAside("A restart cleared it."));
  await waitUntil(thread, (s) => s.fold?.asides[0]?.entries[0]?.status === "answered");
};

describe("the thread's Aside, mounted", () => {
  test("/btw opens the sheet, and once closed the header's pill opens it again", () =>
    withThread(async (host, thread) => {
      const screen = mounted(thread);

      expect(screen.current().onOpen).toBeNull();
      expect(screen.sheet().open).toBe(false);

      await askAndAnswer(host, thread);
      screen.rerender();
      expect(screen.sheet().open).toBe(true);
      expect(screen.sheet().view.open?.entries[0]?.answer).toBe("A restart cleared it.");

      screen.sheet().onClose();
      expect(screen.sheet().open).toBe(false);
      screen.current().onOpen?.();
      expect(screen.sheet().open).toBe(true);
      screen.unmount();
    }));

  test("Bring into session adds to the composer's text, closes the sheet and sends nothing", () =>
    withThread(async (host, thread) => {
      const screen = mounted(thread);

      await askAndAnswer(host, thread);
      thread.type("Warm it first.");
      screen.rerender();
      const entry = screen.sheet().view.open?.entries[0];

      if (entry === undefined) throw new Error("no answer to bring in");
      screen.sheet().onBringIn(entry);

      const { text } = thread.get();

      expect(text.startsWith("Warm it first.\n\n")).toBe(true);
      expect(text).toContain("A restart cleared it.");
      expect(screen.sheet().open).toBe(false);
      expect(host.commands).toEqual([]);
      screen.unmount();
    }));

  test("a failure from before the Host went away is gone when it comes back", () =>
    withThread(async (host, thread) => {
      const screen = mounted(thread);

      host.refuseNextAside("no-runner");
      await thread.asides.ask("why?");
      expect(SheetNotice.$is("Failed")(screen.sheet().sheet.notice)).toBe(true);

      screen.away("garden-pi offline");
      expect(screen.sheet().sheet.notice).toEqual(SheetNotice.Away());
      screen.away(null);

      expect(screen.sheet().sheet.notice).toEqual(SheetNotice.None());
      screen.unmount();
    }));

  test("another session's sheet starts closed, and the first one's changes no longer reach it", () =>
    withThread((host, thread) =>
      withThread(async (_, other) => {
        const screen = mounted(thread);

        await askAndAnswer(host, thread);
        expect(screen.sheet().open).toBe(true);
        screen.show(other);

        expect(screen.sheet().open).toBe(false);
        expect(screen.current().onOpen).toBeNull();
        thread.asides.type("left behind");

        expect(screen.sheet().draft).toBe("");
        screen.unmount();
      })
    ));

  test("before the thread opens there is neither pill nor sheet", () => {
    expect(mounted(null).current()).toEqual({ onOpen: null, sheet: null });
  });
});
