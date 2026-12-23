/**
 * What follows an update under interleavings (08-7), through the real `actions.ts`: updates and
 * discards overlap, their replies arrive in any order, and the Host's folds (fetching, a reported
 * head that leaves it stale, ready at a new head) land before or after each reply.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { ReviewCheckoutState } from "@polaris/protocol";
import { Predicate } from "effect";
import type { OpenPull, RequestInput, RequestOutput, Result } from "../../../../../shared/api.ts";
import { standInBridge } from "../../../bridge.ts";
import { drawers } from "../../../terminal/store.ts";
import {
  clearCheckoutFlows,
  discardAndRemove,
  type Held,
  observeCheckout,
  startRunIn,
  updateCheckout,
} from "../actions.ts";
import { checkoutOf, setUp } from "../harness.testing.tsx";

type Dispatched = Result<RequestOutput<"dispatch">>;

type Act =
  | { readonly op: "run" }
  | { readonly op: "update" }
  | { readonly op: "discard" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean }
  | { readonly op: "fold"; readonly state: ReviewCheckoutState; readonly newHead: boolean }
  | { readonly op: "other" };

interface App {
  readonly pull: OpenPull;
  held: Held;
  /** Updates the Host hasn't answered, in the order they were sent. */
  readonly replies: Array<(answer: Dispatched) => void>;
  readonly counts: () => { readonly removes: number; readonly opens: number };
  at: number;
}

interface Snap {
  readonly removes: number;
  readonly opens: number;
  readonly unanswered: number;
}

let trial = 0;

const REFUSED = { code: "Rejected", message: "closed" } as const;

const SENT: Dispatched = { ok: true, value: { sequence: null } };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const stamp = (at: number) => new Date(Date.UTC(2026, 9, 1, 0, at)).toISOString();

const flows = host<App, Act, null, Snap>({
  open() {
    trial += 1;
    const { pull, bridge } = setUp();
    const replies: Array<(answer: Dispatched) => void> = [];

    bridge.answer("dispatch", ({ command }: RequestInput<"dispatch">) =>
      Predicate.isTagged(command, "UpdateReviewCheckout")
        ? new Promise<Dispatched>((resolve) => replies.push(resolve))
        : SENT
    );
    // SAFETY: a terminal id is a branded string the Host makes up.
    bridge.answerOk("terminal.open", { terminalId: "t-run" } as RequestOutput<"terminal.open">);

    return {
      pull,
      held: {
        hostKey: `tear-follow-${trial}`,
        hostLabel: "Vega Studio",
        checkout: checkoutOf(pull, {
          state: "stale",
          head: "h0",
          latestHead: "h-latest",
          updatedAt: stamp(0),
        }),
      },
      replies,
      counts: () => ({
        removes: bridge
          .sent("dispatch")
          .filter(({ command }) => Predicate.isTagged(command, "RemoveReviewCheckout")).length,
        opens: bridge.sent("terminal.open").length,
      }),
      at: 0,
    };
  },
  async act(app, a) {
    switch (a.op) {
      case "run":
        await startRunIn(app.held, "bun dev");
        break;
      case "update":
        void updateCheckout(app.held);
        break;
      case "discard":
        void discardAndRemove(app.held);
        break;
      case "reply": {
        const [resolve] = app.replies.splice(a.index, 1);

        resolve?.(a.ok ? SENT : { ok: false as const, error: REFUSED });
        break;
      }

      case "fold": {
        app.at += 1;
        const { checkout } = app.held;
        const head = a.newHead ? `h${app.at}` : checkout.head;

        app.held = {
          ...app.held,
          checkout: checkoutOf(app.pull, {
            state: a.state,
            head,
            latestHead: checkout.latestHead,
            updatedAt: stamp(app.at),
          }),
        };
        observeCheckout(app.held);
        break;
      }

      case "other":
        observeCheckout(app.held);
        break;
    }

    await flush();

    return null;
  },
  observe: (app) => ({ ...app.counts(), unanswered: app.replies.length }),
  async close(app) {
    for (const resolve of app.replies.splice(0)) resolve({ ok: false, error: REFUSED });
    await flush();
    clearCheckoutFlows();
    drawers.setState({}, true);
    standInBridge(null);
  },
});

interface Fold {
  readonly state: ReviewCheckoutState;
  readonly head: number;
  readonly at: number;
}

/** The update whose follow-up is pending: the newest one sent with something to follow. */
interface Follow {
  readonly after: "remove" | "restart";
  readonly request: number;
  readonly since: Fold;
  fetched: boolean;
  /** The latest fold before the reply. */
  seen: Fold | null;
  replied: boolean;
}

interface State {
  running: boolean;
  /** Unanswered updates, by request number, in the order they were sent. */
  unanswered: Array<number>;
  requests: number;
  follow: Follow | null;
  checkout: Fold;
  removes: number;
  opens: number;
}

/** The update ran: the checkout is ready, or rests at a new head, or the Host was seen fetching. */
const verdict = (f: Follow, fold: Fold): "settled" | "cancelled" | null => {
  if (fold.at === f.since.at || fold.state === "fetching") return null;
  const ran = f.fetched || fold.head !== f.since.head;

  if (fold.state === "ready" || (fold.state === "stale" && ran)) return "settled";

  if (fold.state === "stale") return null;

  return ran || fold.state !== f.since.state ? "cancelled" : null;
};

const perform = (state: State, after: Follow["after"]) => {
  if (after === "remove") {
    state.removes += 1;
    state.running = false;
  } else {
    state.opens += 1;
    state.running = true;
  }
};

const conclude = (state: State, f: Follow, fold: Fold) => {
  const v = verdict(f, fold);

  if (v === null) return;

  if (v === "settled") perform(state, f.after);
  state.follow = null;
};

const begin = (state: State, after: Follow["after"] | null) => {
  const request = ++state.requests;

  state.unanswered.push(request);
  state.running = false;

  if (after === null) return;
  const merged = state.follow?.after === "remove" ? "remove" : after;

  state.follow = {
    after: merged,
    request,
    since: state.checkout,
    fetched: false,
    seen: null,
    replied: false,
  };
};

const reply = (state: State, index: number, ok: boolean) => {
  const [request] = state.unanswered.splice(index, 1);
  const f = state.follow;

  // Only the newest update's reply decides; an older one changes nothing.
  if (f === null || f.replied || request !== f.request) return;

  if (!ok) {
    if (f.after === "restart") perform(state, "restart");
    state.follow = null;

    return;
  }

  f.replied = true;

  if (f.seen !== null) conclude(state, f, f.seen);
};

const fold = (state: State, a: Extract<Act, { op: "fold" }>) => {
  const at = state.checkout.at + 1;

  state.checkout = { state: a.state, head: a.newHead ? at : state.checkout.head, at };
  const f = state.follow;

  if (f === null) return;

  if (state.checkout.state === "fetching") f.fetched = true;

  if (f.replied) conclude(state, f, state.checkout);
  else f.seen = state.checkout;
};

export default test<Act, State, { flows: typeof flows }>({
  id: "checkout-follow-up",
  maxSteps: 14,
  hosts: { flows },
  state: () => ({
    running: false,
    unanswered: [],
    requests: 0,
    follow: null,
    checkout: { state: "stale", head: 0, at: 0 },
    removes: 0,
    opens: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "fold", state: "fetching", newHead: false }, 2),
      choice<Act>({ op: "fold", state: "ready", newHead: true }, 2),
      choice<Act>({ op: "fold", state: "stale", newHead: true }),
      // A head GitHub reported: still stale at the old head, with a newer `updatedAt`.
      choice<Act>({ op: "fold", state: "stale", newHead: false }, 2),
      choice<Act>({ op: "fold", state: "blocked", newHead: false }),
      choice<Act>({ op: "other" }),
    ];

    if (!w.state.running) out.push(choice<Act>({ op: "run" }, 3));

    if (w.state.unanswered.length < 3) {
      out.push(choice<Act>({ op: "update" }, 3));
      out.push(choice<Act>({ op: "discard" }, 2));
    }

    for (let index = 0; index < w.state.unanswered.length; index++) {
      out.push(choice<Act>({ op: "reply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, ok: false }));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;

    switch (a.op) {
      case "run":
        s.running = true;
        s.opens += 1;
        break;
      case "update":
        begin(s, s.running ? "restart" : null);
        break;
      case "discard":
        begin(s, "remove");
        break;
      case "reply":
        reply(s, a.index, a.ok);
        break;
      case "fold":
        fold(s, a);
        break;
      case "other":
        break;
    }

    w.hosts.flows.send(a);
  },
  check(w) {
    const snap = w.snapshots.flows;

    expect(snap.unanswered, "every-update-is-sent").toEqual(w.state.unanswered.length);
    expect(snap.removes, "a-discard-removes-once-the-update-ran-never-before").toEqual(
      w.state.removes
    );
    expect(snap.opens, "a-stopped-run-starts-again-once-the-update-ran-never-before").toEqual(
      w.state.opens
    );
  },
});
