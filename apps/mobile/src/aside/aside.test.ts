import { describe, expect, test } from "bun:test";
import { AsideAnswerer, AsideEntryId } from "@polaris/protocol";
import { Effect } from "effect";
import {
  ASIDE_BUSY,
  openThread,
  type ThreadController,
  type ThreadState,
} from "../thread/controller.ts";
import {
  type FakeHost,
  makeFakeHost,
  sessionId,
  snapshot,
  turn,
} from "../thread/daemon.testing.ts";
import { daemonThreadSource } from "../thread/source.ts";
import {
  answererLine,
  asideCommand,
  asideView,
  bringInto,
  endedLine,
  failureLine,
} from "./model.ts";
import { asideSheetOf, SheetBody } from "./sheetView.ts";

const WITH_ASIDES = new Set(["session.steer", "session.asides"]);

const until = (thread: ThreadController, ok: (state: ThreadState) => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 400; i++) {
      if (ok(thread.get())) return thread.get();
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }

    return yield* Effect.die(new Error(`never reached; held ${JSON.stringify(thread.get())}`));
  });

const withThread = (
  run: (host: FakeHost, thread: ThreadController) => Effect.Effect<void>,
  capabilities: ReadonlySet<string> = WITH_ASIDES
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost();
        const source = daemonThreadSource({ live: host.live, capabilities });
        const thread = openThread(source, sessionId, { draftDelayMs: 10, hostName: "lucas-rpi" });

        yield* host.push(snapshot([{ turn: turn(0, { status: "working", endedAt: null }) }]));
        yield* until(thread, (s) => s.fold !== null);
        yield* Effect.ensuring(
          run(host, thread),
          Effect.sync(() => thread.dispose())
        );
      })
    )
  );

const view = (thread: ThreadController) => asideView(thread.get().fold?.asides ?? []);

describe("/btw in the thread composer", () => {
  test.each([
    ["/btw why is the cache cold?", "why is the cache cold?"],
    ["  /btw   two\nlines ", "two\nlines"],
    ["/btw", ""],
    ["/BTW why?", "why?"],
  ])("%p asks %p", (text, question) => expect(asideCommand(text)).toBe(question));

  test.each(["/btwx why", "why /btw", "/review"])("%p is not an aside", (text) =>
    expect(asideCommand(text)).toBeNull()
  );

  test("mid-Turn, Send asks the Aside and sends nothing to the session", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        thread.type("/btw what does the migration touch?");
        expect(yield* Effect.promise(() => thread.submit())).toBe(false);
        expect(thread.get().text).toBe("");
        expect(thread.asides.get().sheet.value).toBe("open");

        yield* until(thread, () => view(thread).answering !== null);
        yield* host.answerAside("Only the ", "streaming");
        yield* until(thread, () => view(thread).answering?.answer === "Only the ");
        yield* host.answerAside("sessions table.");
        yield* until(thread, () => view(thread).open?.entries[0]?.status === "answered");

        const entry = view(thread).open?.entries[0];
        expect(entry?.answer).toBe("Only the sessions table.");
        expect(entry?.question).toBe("what does the migration touch?");
        expect(host.commands).toEqual([]);
        expect(thread.get().steers).toEqual([]);
        expect(thread.get().queued).toEqual([]);
      })
    ));

  test("Queue while Working asks the Aside and leaves the queue empty", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        thread.type("/btw x");
        expect(thread.queue()).toBe(false);
        yield* until(thread, () => view(thread).answering !== null);

        expect(host.asked).toEqual(["x"]);
        expect(thread.get().queued).toEqual([]);
        expect(thread.get().text).toBe("");
        expect(host.commands).toEqual([]);
      })
    ));

  test("other text is left for the session", () =>
    withThread((host, thread) =>
      Effect.sync(() => {
        thread.type("Run the migration");
        expect(thread.queue()).toBe(true);
        expect(thread.get().queued.map((q) => q.text)).toEqual(["Run the migration"]);
        expect(host.asked).toEqual([]);
        expect(thread.asides.get().sheet.value).toBe("closed");
      })
    ));

  test.each([
    ["an ask is still on its way", "held"],
    ["the last question is still answering", "answering"],
  ])("while %s, a second /btw keeps its text and says why", (_label, kind) =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        if (kind === "held") host.holdAsides();
        thread.type("/btw first");
        thread.queue();

        if (kind === "answering") yield* until(thread, () => view(thread).answering !== null);
        else yield* until(thread, () => thread.asides.get().asking !== null);

        thread.type("/btw second");
        expect(thread.queue()).toBe(false);
        expect(thread.get().text).toBe("/btw second");
        expect(thread.get().error).toBe(ASIDE_BUSY);
        expect(thread.get().queued).toEqual([]);

        yield* host.releaseAsides();
        yield* until(thread, () => thread.asides.get().asking === null);
        expect(host.asked).toEqual(["first"]);
      })
    )
  );

  test("a /btw the Host refuses comes back to the composer", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        host.refuseNextAside("no-runner");
        thread.type("/btw why?");
        thread.queue();
        yield* until(thread, () => thread.get().text === "/btw why?");
        expect(thread.asides.get().failure?.reason.refused).toBe("no-runner");
      })
    ));
});

describe("the Aside sheet's calls", () => {
  test("a question on its way shows in the sheet, not the empty hint (17-3)", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const sheet = () => {
          const { asking, failure, draft } = thread.asides.get();

          return asideSheetOf({ view: view(thread), asking, failure, draft, away: false });
        };

        host.holdAsides();
        thread.asides.type("which tests?");
        void thread.asides.ask();
        yield* until(thread, () => thread.asides.get().asking !== null);

        expect(thread.asides.get().draft).toBe("");
        expect(sheet().body).toEqual(SheetBody.Exchanges({ entries: [], pending: "which tests?" }));

        yield* host.releaseAsides();
        yield* until(thread, () => view(thread).answering !== null);
        expect(sheet().body).toMatchObject({ pending: null });
        expect(SheetBody.$is("Exchanges")(sheet().body)).toBe(true);
      })
    ));

  test("a refused question comes back to the field with the reason", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        host.refuseNextAside("no-transcript");
        const taken = yield* Effect.promise(() => thread.asides.ask("is it done?"));

        expect(taken).toBe(false);
        expect(thread.asides.get().draft).toBe("is it done?");
        const failure = thread.asides.get().failure;
        expect(failure === null ? null : failureLine(failure.reason, "lucas-rpi")).toBe(
          "Nothing to answer from yet: no turn has run"
        );
      })
    ));

  test("a follow-up while one is answering is refused until it's stopped", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => thread.asides.ask("first"));
        yield* host.answerAside("Half an ans", "streaming");
        yield* until(thread, () => view(thread).answering?.answer === "Half an ans");

        expect(yield* Effect.promise(() => thread.asides.ask("second"))).toBe(false);
        expect(thread.asides.get().failure?.reason.refused).toBe("answering");

        const answering = view(thread).answering;
        yield* Effect.promise(() => thread.asides.stop(answering?.id ?? AsideEntryId.make("-")));
        yield* until(thread, () => view(thread).answering === null);
        const stopped = view(thread).open?.entries[0];
        expect(stopped?.answer).toBe("Half an ans");
        expect(stopped === undefined ? null : endedLine(stopped)).toBe("Stopped");

        expect(yield* Effect.promise(() => thread.asides.ask("second"))).toBe(true);
        yield* until(thread, () => view(thread).open?.entries.length === 2);
      })
    ));

  test("Clear keeps the Aside readable among the earlier ones; the next ask opens another", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => thread.asides.ask("first"));
        yield* host.answerAside("One.");
        yield* Effect.promise(() => thread.asides.clear());
        yield* until(thread, () => view(thread).earlier.length === 1 && view(thread).open === null);
        expect(view(thread).earlier.map((a) => a.entries[0]?.answer)).toEqual(["One."]);

        yield* Effect.promise(() => thread.asides.ask("again"));
        yield* until(thread, () => view(thread).open !== null);
        expect(view(thread).open?.entries.map((e) => e.question)).toEqual(["again"]);
        expect(view(thread).earlier).toHaveLength(1);
      })
    ));

  test("a Host without Asides says so, and the question stays in the field", () =>
    withThread(
      (_host, thread) =>
        Effect.gen(function* () {
          expect(yield* Effect.promise(() => thread.asides.ask("why?"))).toBe(false);
          const failure = thread.asides.get().failure;
          expect(failure === null ? null : failureLine(failure.reason, "lucas-rpi")).toBe(
            "Polaris on lucas-rpi needs an upgrade to answer asides"
          );
          expect(thread.asides.get().draft).toBe("why?");
        }),
      new Set(["session.steer"])
    ));
});

describe("an answer in the sheet", () => {
  test("names who answered only when it isn't the session's Harness", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        host.answerWith(new AsideAnswerer({ harness: "codex", model: null }));
        yield* Effect.promise(() => thread.asides.ask("which tests?"));
        yield* until(thread, () => view(thread).answering !== null);
        const entry = view(thread).answering;

        expect(entry === null ? null : answererLine(entry, "codex")).toBe("Answer");
        expect(entry === null ? null : answererLine(entry, "claude")).toBe("Answered by Codex");
      })
    ));

  test("Bring into session fills the composer after what's typed, and sends nothing", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => thread.asides.ask("Which tests? "));
        yield* host.answerAside(" The store ones. ");
        yield* until(thread, () => view(thread).open?.entries[0]?.status === "answered");
        const entry = view(thread).open?.entries[0];

        thread.type("Also:");

        if (entry !== undefined) thread.type(bringInto(thread.get().text, entry));

        expect(thread.get().text).toBe(
          "Also:\n\nFrom an aside:\n\nQ: Which tests?\n\nA: The store ones."
        );
        expect(host.commands).toEqual([]);
      })
    ));
});
