/**
 * ENG-1692: an unfolded Duo shows a constellation's Lead thread with its Output, whichever way it
 * was opened. The focus is read as `useNavigation` reads it, off Expo Router's own reducers.
 */
import { describe, expect, test } from "bun:test";
import { getRouteInfoFromState } from "expo-router/build/global-state/getRouteInfoFromState.js";
import { focusAt, type Focus, focusOf } from "../navigation/href.ts";
import { leaveScreen, movesOver } from "../navigation/moves.ts";
import type { Route } from "../navigation/route.ts";
import { testRouter } from "../navigation/router.testing.ts";
import { sheetHref } from "../sheet/registry.ts";
import { arrangementOf, frontOf, type LeadThread } from "./arrangement.ts";
import type { Posture } from "./posture.ts";

const unfolded: Posture = {
  kind: "unfolded",
  first: { x: 0, y: 0, width: 455.5, height: 669 },
  second: { x: 495.5, y: 0, width: 455.5, height: 669 },
  division: { x: 455.5, y: 0, width: 40, height: 669 },
};

const halfFolded: Posture = {
  kind: "halfFolded",
  top: { x: 0, y: 0, width: 669, height: 455.5 },
  bottom: { x: 0, y: 495.5, width: 669, height: 455.5 },
  division: { x: 0, y: 455.5, width: 669, height: 40 },
};

const constellation: Route = { screen: "constellation", hostId: "h", constellationId: "c" };

const lead: LeadThread = { hostId: "h", constellationId: "c", sessionId: "lead" };

const worker: Route = { screen: "thread", hostId: "h", sessionId: "worker" };

/** The app over the real root stack: DuoShell's `useNavigation`, kept across each commit. */
const app = () => {
  const router = testRouter();
  const moves = movesOver(router);

  const read = () => {
    const container = {
      index: 0,
      routes: [{ key: "__root", name: "__root", state: router.rootStack() }],
    };

    // SAFETY: the container Expo Router wraps the root stack in; only its routes are read.
    const info = getRouteInfoFromState(container as never);

    return { segments: info.segments, params: info.params, stack: router.rootStack() };
  };

  const first = read();
  let focus: Focus = focusAt(first.segments, first.params, first.stack);

  router.subscribe(() => {
    const now = read();

    focus = focusOf(focus, now.segments, now.params, now.stack);
  });

  /** What the second pane shows, with these constellation screens naming their Lead. */
  const second = (leads: ReadonlyArray<LeadThread>, posture: Posture = unfolded) => {
    const front = frontOf(focus.top, leads);
    const arrangement = arrangementOf(posture, front);

    return arrangement.kind === "output" && front.screen === "thread"
      ? `output ${front.sessionId}`
      : arrangement.kind;
  };

  return { router, moves, second };
};

describe("a constellation's Lead thread, unfolded (ENG-1692)", () => {
  test("opened from Sessions, it shows the Lead's Output", () => {
    const { moves, second } = app();

    moves.push(constellation);

    expect(second([lead])).toBe("output lead");
  });

  test("opened from a notification over another thread, it shows the Lead's Output", () => {
    const { moves, second } = app();

    moves.push(worker);
    moves.openRoute(constellation);

    expect(second([lead])).toBe("output lead");
  });

  test("with its Tasks sheet open and after it closes, it keeps the Lead's Output", () => {
    const { router, moves, second } = app();

    moves.push(constellation);
    router.push(sheetHref("tasks", 1));
    const sheet = router.screen(router.topKey());

    expect(second([lead])).toBe("output lead");

    leaveScreen(sheet);

    expect(second([lead])).toBe("output lead");
  });

  test("a worker opened from it shows the worker's, and Back the Lead's again", () => {
    const { moves, second } = app();

    moves.push(constellation);
    moves.push(worker);

    expect(second([lead])).toBe("output worker");

    moves.back();

    expect(second([lead])).toBe("output lead");
  });

  test("half-folded, it is the laptop", () => {
    const { moves, second } = app();

    moves.push(constellation);

    expect(second([lead], halfFolded)).toBe("laptop");
  });

  test("until its screen names the Lead, or for another constellation's Lead, it keeps the Aside", () => {
    const { moves, second } = app();

    moves.push(constellation);

    expect(second([])).toBe("aside");
    expect(second([{ ...lead, constellationId: "other" }])).toBe("aside");
  });
});
