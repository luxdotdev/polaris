/**
 * One new agent session's late move under interleavings: the Host's answer against swipes back that
 * finish or are let go, screens and sheets over it, links, and actions still in the router's queue.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { sheetHref } from "../sheet/registry.ts";
import { leaveScreen, type Moves, movesOver, screenMoves, type ScreenMoves } from "./moves.ts";
import { type Swipe, type TestRouter, testRouter } from "./router.testing.ts";
import type { Route } from "./route.ts";

const STARTED: Route = { screen: "thread", hostId: "h", sessionId: "started", rise: true };

const OTHER: Route = { screen: "thread", hostId: "h", sessionId: "other" };

const OPS = [
  "answer",
  "back",
  "swipe",
  "let-go",
  "finish",
  "push",
  "sheet",
  "close-top",
  "link",
  "drain",
] as const;

type Op = (typeof OPS)[number];

interface App {
  readonly router: TestRouter;
  readonly moves: Moves;
  readonly screen: ScreenMoves;
  /** The new agent session's screen instance. */
  readonly key: string;
  swipe: { readonly on: string; readonly hand: Swipe } | null;
  answered: boolean;
  /** The user left the screen: by its Back, a swipe that finished, or a link that closed it. */
  left: boolean;
  /** Actions may be waiting in the router's queue. */
  queued: boolean;
  /** One of them opens a screen or a sheet over the one in front. */
  opening: boolean;
}

interface Snap {
  readonly names: ReadonlyArray<string>;
  /** How many screens show the thread that was started. */
  readonly started: number;
  readonly inFront: boolean;
  readonly swiping: boolean;
  readonly answered: boolean;
  readonly left: boolean;
  readonly queued: boolean;
  readonly opening: boolean;
}

const isSheet = (name: string | undefined) => name?.startsWith("sheet/") === true;

const startedIn = (router: TestRouter) =>
  router.stack().filter((route) => route.screen === "thread" && route.sessionId === "started")
    .length;

const endSwipe = (app: App, finished: boolean) => {
  const { swipe } = app;

  if (swipe === null) return;
  app.swipe = null;

  if (!finished) return swipe.hand.cancel();

  if (swipe.on === app.key) app.left = true;
  swipe.hand.finish();
};

const RUN: Readonly<Record<Op, (app: App) => void>> = {
  answer: (app) => {
    app.answered = true;
    app.screen.replace(STARTED);
  },
  back: (app) => {
    app.left = true;
    app.screen.back();
  },
  swipe: (app) => {
    app.swipe = { on: app.router.topKey(), hand: app.router.swipeBack() };
  },
  "let-go": (app) => endSwipe(app, false),
  finish: (app) => endSwipe(app, true),
  push: ({ moves }) => moves.push(OTHER),
  sheet: ({ router }) => router.push(sheetHref("a", 1)),
  "close-top": ({ router }) =>
    isSheet(router.names().at(-1)) ? leaveScreen(router.screen(router.topKey())) : router.back(),
  link: (app) => {
    app.left = true;
    app.moves.openRoute(OTHER);
  },
  drain: ({ router }) => router.drain(),
};

const phone = host<App, Op, null, Snap>({
  open: () => {
    const router = testRouter();
    const moves = movesOver(router);

    moves.openNewSession();
    const key = router.topKey();
    const screen = screenMoves(router.screen(key), router);

    screen.follow();
    router.hold();

    return {
      router,
      moves,
      screen,
      key,
      swipe: null,
      answered: false,
      left: false,
      queued: false,
      opening: false,
    };
  },
  act: (app, op) => {
    RUN[op](app);
    // A swipe starts only on a settled router, and queues nothing itself.
    app.queued = op !== "drain" && op !== "swipe";
    app.opening = app.queued && (app.opening || op === "push" || op === "sheet");

    return null;
  },
  observe: ({ router, key, swipe, answered, left, queued, opening }) => ({
    names: router.names(),
    started: startedIn(router),
    inFront: router.topKey() === key,
    swiping: swipe !== null,
    answered,
    left,
    queued,
    opening,
  }),
  close: () => undefined,
});

/** What the user, the Host and the router can do next. */
const possible = (s: Snap): Readonly<Record<Op, boolean>> => {
  const free = !s.swiping;
  const over = s.names.length > 1;

  return {
    answer: !s.answered,
    // A push may still be in the queue: until it drains, the tap lands on this screen (ENG-1800).
    back: free && !s.left && s.inFront && !(s.answered && s.opening),
    swipe: free && !s.queued && over && !isSheet(s.names.at(-1)),
    "let-go": s.swiping,
    finish: s.swiping,
    push: free && s.names.length < 4,
    sheet: free && s.names.length < 4,
    "close-top": free && over && !s.inFront,
    link: true,
    drain: s.queued,
  };
};

const WEIGHTS: Partial<Record<Op, number>> = { answer: 2, swipe: 3, "close-top": 2, drain: 4 };

export default test<Op, undefined, { phone: typeof phone }>({
  id: "mobile-late-moves",
  maxSteps: 16,
  hosts: { phone },
  choices(w): Choice<Op>[] {
    const can = possible(w.snapshots.phone);

    return OPS.flatMap((op) => (can[op] ? [choice<Op>(op, WEIGHTS[op] ?? 1)] : []));
  },
  act(w, op) {
    w.hosts.phone.send(op);
  },
  check(w) {
    const s = w.snapshots.phone;
    const seen = JSON.stringify(s);

    assert(s.started <= 1, "one-thread-per-start", seen);

    if (s.queued || s.swiping) return;
    assert(!(s.left && s.started > 0), "a-left-screen-opens-nothing", seen);
    assert(
      !(s.answered && s.inFront),
      "an-answered-screen-in-front-gives-way",
      `still New session: ${seen}`
    );
  },
});
