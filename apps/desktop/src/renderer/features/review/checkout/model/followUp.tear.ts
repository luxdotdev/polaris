/**
 * What follows an update under interleavings (08-7): the command's reply, the Host's folds of
 * the checkout and other checkouts' changes (each re-observes this one unchanged) in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { ReviewCheckoutState } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { followUpMachine, isFollowUpEffect } from "./followUp.ts";

const KEY = "h1 c1";

type After = "remove" | "restart";

type Act =
  | { readonly op: "begin"; readonly after: After }
  | { readonly op: "reply"; readonly ok: boolean }
  | { readonly op: "fold"; readonly state: ReviewCheckoutState }
  | { readonly op: "other" };

interface Reply {
  /** The checkout's `updatedAt` when the store was stepped. */
  readonly at: number;
  readonly effects: ReadonlyArray<string>;
}

interface App {
  readonly store: ReturnType<typeof createMachineStore<typeof followUpMachine>>;
  state: ReviewCheckoutState;
  at: number;
}

const stamp = (at: number) => `t${at}`;

const effectsOf = (emitted: ReadonlyArray<unknown>) =>
  emitted.flatMap((e) => (isFollowUpEffect(e) ? [e.type] : []));

const flows = host<App, Act, Reply, { readonly value: string }>({
  open: () => ({ store: createMachineStore(followUpMachine), state: "blocked", at: 0 }),
  act(app, a) {
    const seen = () =>
      effectsOf(
        app.store.step(KEY, { type: "seen", state: app.state, updatedAt: stamp(app.at) }).emitted
      );

    switch (a.op) {
      case "begin": {
        const after =
          a.after === "remove"
            ? { kind: "remove" as const }
            : { kind: "restart" as const, command: "bun dev" };

        app.store.send(KEY, { type: "begin", after, since: stamp(app.at) });

        return { at: app.at, effects: [] };
      }

      case "reply":
        return {
          at: app.at,
          effects: effectsOf(app.store.step(KEY, { type: "sent", ok: a.ok }).emitted),
        };

      case "fold":
        app.at += 1;
        app.state = a.state;

        return { at: app.at, effects: seen() };

      case "other":
        return { at: app.at, effects: seen() };
    }
  },
  observe: (app) => ({ value: String(app.store.get(KEY).value) }),
  close(app) {
    app.store.clear();
  },
});

type Outcome = "rest" | "cancel" | null;

interface Pending {
  readonly after: After;
  readonly since: number;
  /** null until the command's reply. */
  replied: boolean | null;
  /** What the latest fold after the command means, while the reply is awaited. */
  early: Outcome;
}

interface State {
  pending: Pending | null;
  /** The act whose reply comes next. */
  last: Act | null;
}

const outcomeOf = (state: ReviewCheckoutState): Outcome => {
  if (state === "fetching") return null;

  return state === "ready" || state === "stale" ? "rest" : "cancel";
};

/** The command's reply: a failed send settles it at once; an ok one acts on an early fold. */
const onReply = (state: State, p: Pending, ok: boolean, r: Reply) => {
  p.replied = ok;

  if (!ok) {
    expect(r.effects, "a-failed-send-restarts-a-stopped-run-only").toEqual(
      p.after === "restart" ? ["restart"] : []
    );
    state.pending = null;

    return;
  }

  expect(r.effects.length, "a-fold-before-the-reply-is-acted-on-at-the-reply").toEqual(
    p.early === "rest" ? 1 : 0
  );

  if (p.early !== null) state.pending = null;
};

/** A fold after the command: kept until the reply, or acted on after it. */
const onFold = (state: State, p: Pending, folded: ReviewCheckoutState, r: Reply) => {
  const outcome = outcomeOf(folded);

  if (p.replied === null) {
    expect(r.effects, "nothing-follows-before-the-reply").toEqual([]);
    p.early = outcome;

    return;
  }

  expect(r.effects.length, "a-fold-at-rest-after-the-command-settles-it").toEqual(
    outcome === "rest" ? 1 : 0
  );

  if (outcome !== null) state.pending = null;
};

export default test<Act, State, { flows: typeof flows }>({
  id: "checkout-follow-up",
  maxSteps: 12,
  hosts: { flows },
  state: () => ({ pending: null, last: null }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "fold", state: "fetching" }, 2),
      choice<Act>({ op: "fold", state: "ready" }, 2),
      choice<Act>({ op: "fold", state: "stale" }),
      choice<Act>({ op: "fold", state: "blocked" }),
      choice<Act>({ op: "fold", state: "removing" }),
      choice<Act>({ op: "other" }, 2),
    ];

    if (w.state.pending === null) {
      out.push(choice<Act>({ op: "begin", after: "remove" }, 3));
      out.push(choice<Act>({ op: "begin", after: "restart" }, 3));
    } else if (w.state.pending.replied === null) {
      out.push(choice<Act>({ op: "reply", ok: true }, 3));
      out.push(choice<Act>({ op: "reply", ok: false }));
    }

    return out;
  },
  act(w, a) {
    if (a.op === "begin")
      w.state.pending = { after: a.after, since: -1, replied: null, early: null };
    w.state.last = a;
    w.hosts.flows.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: flows.act only returns Reply values.
    const r = raw as Reply;
    const a = w.state.last;
    const p = w.state.pending;

    if (a === null) return;

    for (const effect of r.effects)
      expect(effect, "it-does-what-was-asked").toEqual(p?.after ?? "");

    if (p === null || a.op === "begin") {
      if (p !== null) w.state.pending = { ...p, since: r.at };
      expect(r.effects, "nothing-follows-without-an-update").toEqual([]);

      return;
    }

    if (a.op === "reply") onReply(w.state, p, a.ok, r);
    else if (a.op === "other") {
      // Another checkout changed: this one is observed again, unchanged (08-7's lost removal).
      expect(r.effects, "an-unchanged-checkout-settles-nothing").toEqual([]);
    } else onFold(w.state, p, a.state, r);
  },
  check(w) {
    const { value } = w.snapshots.flows;

    expect(value === "idle", "idle-exactly-when-nothing-is-pending").toEqual(
      w.state.pending === null
    );
  },
});
