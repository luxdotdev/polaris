import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Effect } from "effect";
import { openThread, type ThreadController } from "./controller.ts";
import {
  type FakeHost,
  makeFakeHost,
  sessionId,
  snapshot,
  suggested,
  turn,
} from "./daemon.testing.ts";
import { daemonThreadSource } from "./source.ts";
import { offeredReply } from "./suggestedReply.ts";
import { until, untilContinuity, WAITING_TEST_MS } from "./until.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

describe("when the Suggested Reply shows", () => {
  test("only in an Idle session's empty composer, for its latest Turn, until dismissed", () => {
    forEveryCombination(
      {
        state: ["idle", "working", "needs-you", "limited", "archived"],
        reply: ["latest", "older", "blank", "none"],
        text: ["", " ", "typed"],
        gone: [null, "t-0", "t-1"],
        sends: [true, false],
      } as const,
      ({ reply, ...input }) => {
        const replies = {
          latest: suggested(1, " Go with B.\n"),
          older: suggested(0),
          blank: suggested(1, " \n"),
          none: null,
        };

        const shows =
          input.state === "idle" &&
          reply === "latest" &&
          input.text === "" &&
          input.gone !== "t-1" &&
          input.sends;

        expect(offeredReply({ ...input, reply: replies[reply], latestTurnId: "t-1" })).toEqual(
          shows ? { turnId: "t-1", text: "Go with B." } : null
        );
      }
    );
  });
});

/** The reply the open thread offers, as its screen asks. */
const offeredBy = (thread: ThreadController) => {
  const { fold, text, replyGone } = thread.get();

  return fold === null
    ? null
    : (offeredReply({
        state: fold.session.state,
        reply: fold.session.suggestedReply,
        latestTurnId: fold.turns.at(-1)?.turn.id ?? null,
        text,
        gone: replyGone,
        sends: true,
      })?.text ?? null);
};

const withReply = (run: (host: FakeHost, thread: ThreadController) => Effect.Effect<void>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost();

        const source = daemonThreadSource({
          live: host.live,
          capabilities: new Set(["session.continuity"]),
        });

        const thread = openThread(source, sessionId, { draftDelayMs: 10 });
        yield* Effect.addFinalizer(() => Effect.sync(() => thread.dispose()));
        // First, with its probe draft cleared: a draft after the reply would dismiss it.
        yield* untilContinuity(host, thread);
        yield* host.saveElsewhere("");
        yield* until(thread, (s) => s.text === "");
        yield* host.push(snapshot([{ turn: turn(0) }], { suggestedReply: suggested(0) }));
        yield* until(thread, (s) => s.fold !== null);
        expect(offeredBy(thread)).toBe("Go with B.");
        yield* run(host, thread);
      })
    )
  );

describe("dismissing the Suggested Reply", () => {
  test("typing over it keeps it gone once the field is cleared, until the next Turn's", () =>
    withReply((host, thread) =>
      Effect.gen(function* () {
        thread.type("N");
        thread.type("");
        expect(offeredBy(thread)).toBeNull();

        yield* host.push(
          snapshot([{ turn: turn(0) }, { turn: turn(1) }], {
            suggestedReply: suggested(1, "Ship it."),
          })
        );
        yield* until(thread, (s) => s.fold?.turns.length === 2);
        expect(offeredBy(thread)).toBe("Ship it.");
      })
    ));

  test("a draft from another Client dismisses it, so sending that doesn't bring it back", () =>
    withReply((host, thread) =>
      Effect.gen(function* () {
        yield* host.saveElsewhere("typed on the Mac");
        yield* until(thread, (s) => s.text === "typed on the Mac");
        yield* Effect.promise(() => thread.submit());
        expect(thread.get().text).toBe("");
        expect(offeredBy(thread)).toBeNull();
      })
    ));

  test("a field cleared without having held text keeps it", () =>
    withReply((_, thread) =>
      Effect.sync(() => {
        thread.type("");
        expect(offeredBy(thread)).toBe("Go with B.");
      })
    ));
});
