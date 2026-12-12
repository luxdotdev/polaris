/**
 * Interleaving model (ADR 0143) for the offline card's timer (16-1, LA-H5): hovers, leaves,
 * clicks, dismissals and the indicator hiding and showing, in any order, with time passing.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { virtualClock } from "./cardClock.testing.ts";
import {
  type CardState,
  createCardDriver,
  type CardDriver,
  HOVER_CLOSE_MS,
  HOVER_OPEN_MS,
} from "./offlineCard.ts";

type Act =
  | { readonly op: "shown" | "hidden" | "enter" | "leave" | "press" | "dismiss" }
  | { readonly op: "tick"; readonly ms: number };

interface App {
  readonly card: CardDriver;
  readonly time: ReturnType<typeof virtualClock>;
  showing: boolean;
  /** When the latest enter on the closed card started its wait to open. */
  enteredAt: number | null;
}

interface Snap {
  readonly state: CardState;
  readonly showing: boolean;
  readonly pending: number;
  readonly due: ReadonlyArray<number>;
  readonly now: number;
  readonly enteredAt: number | null;
}

const cardHost = host<App, Act, null, Snap>({
  open: () => {
    const time = virtualClock();

    return { card: createCardDriver(time.clock), time, showing: false, enteredAt: null };
  },
  act(app, a) {
    if (a.op === "tick") app.time.advance(app.time.now() + a.ms);
    else {
      if (a.op === "shown" || a.op === "hidden") app.showing = a.op === "shown";

      if (a.op === "enter" && app.card.get() === "closed") app.enteredAt = app.time.now();
      app.card.send({ type: a.op });
    }

    return null;
  },
  observe: (app) => ({
    state: app.card.get(),
    showing: app.showing,
    pending: app.time.pending(),
    due: app.time.due(),
    now: app.time.now(),
    enteredAt: app.enteredAt,
  }),
  close(app) {
    app.card.reset();
  },
});

const waiting = (state: CardState) => state === "opening" || state === "closing";

export default test<Act, null, { card: typeof cardHost }>({
  id: "offline-card-timer",
  maxSteps: 24,
  concurrency: 2,
  hosts: { card: cardHost },
  state: () => null,
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "shown" }, 2),
      choice<Act>({ op: "hidden" }, 1),
      choice<Act>({ op: "enter" }, 3),
      choice<Act>({ op: "leave" }, 3),
      choice<Act>({ op: "press" }, 1),
      choice<Act>({ op: "dismiss" }, 1),
      choice<Act>({ op: "tick", ms: 50 }, 2),
      choice<Act>({ op: "tick", ms: HOVER_CLOSE_MS }, 2),
      choice<Act>({ op: "tick", ms: HOVER_OPEN_MS }, 2),
    ];
  },
  act(w, a) {
    w.hosts.card.send(a);
  },
  check(w) {
    const snap = w.snapshots.card;

    expect(snap.pending <= 1, "one-timer-at-most").toEqual(true);
    expect(snap.pending === 1, "a-timer-exactly-while-waiting").toEqual(waiting(snap.state));

    if (snap.state === "hidden") expect(snap.pending, "hidden-has-no-timer").toEqual(0);

    // An open by hover waits a full HOVER_OPEN_MS from the latest enter, never a stale timer's.
    if (snap.state === "opening" && snap.enteredAt !== null)
      expect(snap.due, "opens-a-full-wait-after-the-enter").toEqual([
        snap.enteredAt + HOVER_OPEN_MS,
      ]);

    if (!snap.showing) expect(snap.state, "nothing-to-say-means-hidden").toEqual("hidden");
  },
});
