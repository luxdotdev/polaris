/**
 * A `turn/start` racing a Turn the TUI just started (ENG-1470): Codex's app-server steers
 * the input into the active turn and answers with that turn's id (`start_or_steer_turn`,
 * openai/codex@5d24409d). Polaris's Turn joins it: one start, one end, never a second Turn.
 */
import { afterEach, expect, test } from "bun:test";
import { TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import { makeCodexDriver } from "./CodexDriver.ts";
import { cleanup, ofTag, scripted, sessionWith, THREAD, turn } from "./testing/session.ts";

const withSession = sessionWith(makeCodexDriver);

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

const TUI = "t_tui";

const ours = TurnId.make("turn-polaris");

test.each([
  ["the reply comes before the TUI's turn/started", "reply-first"],
  ["the TUI's turn/started comes before the reply", "notification-first"],
] as const)("a turn/start steered into a TUI Turn joins it when %s", async (_name, order) => {
  let finish = () => {};

  let starts = 0;

  const { events, server } = await withSession(
    scripted((request, conn) => {
      if (request.method !== "turn/start") return;

      if (++starts > 1) return conn.reply({ turn: turn("t_next") });
      const tuiStarted = () => conn.notify("turn/started", { threadId: THREAD, turn: turn(TUI) });

      if (order === "notification-first") tuiStarted();
      conn.reply({ turn: turn(TUI) });

      if (order === "reply-first") tuiStarted();
      finish = () =>
        conn.notify("turn/completed", { threadId: THREAD, turn: turn(TUI, "completed") });
    }),
    ({ session, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn({
          turnId: ours,
          prompt: "also run the tests",
          attachments: [],
          model: null,
          effort: null,
        });
        yield* waitFor("TurnStarted");
        finish();
        yield* waitFor("TurnEnded");
        // The joined Turn is over, so the session takes a new one.
        yield* session.sendTurn({
          turnId: TurnId.make("turn-next"),
          prompt: "next",
          attachments: [],
          model: null,
          effort: null,
        });
      })
  );

  expect(ofTag(events, "TurnStarted").map((e) => [e.turnId, e.prompt])).toEqual([
    [ours, "also run the tests"],
    [TurnId.make("turn-next"), "next"],
  ]);
  expect(ofTag(events, "TurnEnded").map((e) => e.turnId)).toEqual([ours]);
  expect(server.requests("turn/start")).toHaveLength(2);
});
