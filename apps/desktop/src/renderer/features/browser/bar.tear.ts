/**
 * Interleaving model (ADR 0143) for the Browser tab's toolbar (01-4): main's folds, typing, ↵ and
 * picks in any order, with each ↵ answer and each pick's end landing late, after the bar moved on.
 */
import { createMachineStore } from "@polaris/view-state";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { BrowserTabId } from "../../../shared/browserContract.ts";
import { type BarContext, barMachine, targetOf } from "./bar.ts";

// SAFETY: model ids.
const A = "a" as BrowserTabId;

// SAFETY: model ids.
const B = "b" as BrowserTabId;

const TABS = [A, B] as const;

const KEY = "session";

type Pending =
  | { readonly kind: "answer"; readonly attempt: number }
  | { readonly kind: "pickEnd"; readonly attempt: number };

interface App {
  readonly store: ReturnType<typeof createMachineStore<typeof barMachine>>;
  readonly pending: Pending[];
  attempts: number;
}

type Act =
  | { readonly op: "activate"; readonly tabId: BrowserTabId | null; readonly driving: boolean }
  | { readonly op: "add" }
  | { readonly op: "edit" }
  | { readonly op: "leave" }
  | { readonly op: "submit" }
  | { readonly op: "pick"; readonly tabId: BrowserTabId }
  | { readonly op: "cancel" }
  | { readonly op: "land"; readonly index: number; readonly ok: boolean };

/** Every step reports the bar before and after it, and what landed if it was a late answer. */
interface Reply {
  readonly act: Act;
  readonly landed: Pending | null;
  readonly before: BarContext;
  readonly after: BarContext;
}

const context = (app: App) => app.store.get(KEY).context;

const land = (app: App, index: number, ok: boolean): Pending | null => {
  const [what] = app.pending.splice(index, 1);

  if (what === undefined) return null;

  if (what.kind === "answer") app.store.send(KEY, { type: "answered", attempt: what.attempt, ok });
  else app.store.send(KEY, { type: "pick.end", attempt: what.attempt });

  return what;
};

const step = (app: App, a: Act): Pending | null => {
  switch (a.op) {
    case "land":
      return land(app, a.index, a.ok);
    case "activate":
      app.store.send(KEY, {
        type: "tabs",
        active: a.tabId,
        ids: TABS,
        driving: a.driving && a.tabId !== null ? [a.tabId] : [],
      });
      break;
    case "add":
      app.store.send(KEY, { type: "add" });
      break;
    case "edit":
      app.store.send(KEY, { type: "edit", text: "docs.example" });
      break;
    case "leave":
      app.store.send(KEY, { type: "leave" });
      break;
    case "cancel":
      app.store.send(KEY, { type: "pick.cancel" });
      break;
    case "submit": {
      // ↵ as the URL bar sends it: main is asked only when the bar took it.
      const attempt = ++app.attempts;

      app.store.send(KEY, { type: "submit", attempt });

      if (context(app).sent?.attempt === attempt) app.pending.push({ kind: "answer", attempt });
      break;
    }

    case "pick": {
      // Any tab, driven or not, as a stale click could ask; main is asked only for a pick the bar took.
      const attempt = ++app.attempts;

      app.store.send(KEY, { type: "pick.start", tabId: a.tabId, attempt });

      if (context(app).picking?.attempt === attempt) app.pending.push({ kind: "pickEnd", attempt });
      break;
    }
  }

  return null;
};

const run = (app: App, act: Act): Reply => {
  const before = context(app);
  const landed = step(app, act);

  return { act, landed, before, after: context(app) };
};

interface Snap {
  readonly bar: BarContext;
  readonly pending: number;
}

const barHost = host<App, Act, Reply, Snap>({
  open: () => ({ store: createMachineStore(barMachine), pending: [], attempts: 0 }),
  act: async (app, a) => run(app, a),
  observe: (app) => ({ bar: context(app), pending: app.pending.length }),
  close: async () => undefined,
});

/** The checks read the snapshots and the replies alone. */
type State = Record<string, never>;

export default test<Act, State, { bar: typeof barHost }>({
  id: "browser-bar",
  maxSteps: 16,
  concurrency: 2,
  hosts: { bar: barHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      ...[null, A, B].flatMap((tabId) =>
        [false, true].map((driving) => choice<Act>({ op: "activate", tabId, driving }, 2))
      ),
      choice<Act>({ op: "add" }),
      choice<Act>({ op: "edit" }, 3),
      choice<Act>({ op: "leave" }),
      choice<Act>({ op: "submit" }, 3),
      ...TABS.map((tabId) => choice<Act>({ op: "pick", tabId }, 2)),
      choice<Act>({ op: "cancel" }),
    ];

    for (let index = 0; index < w.snapshots.bar.pending; index++)
      for (const ok of [true, false]) out.push(choice<Act>({ op: "land", index, ok }, 3));

    return out;
  },
  act(w, a) {
    w.hosts.bar.send(a);
  },
  reply(_w, _sent, raw) {
    // SAFETY: barHost.act only returns Reply values.
    const { act, landed, before, after } = raw as Reply;

    if (act.op === "edit")
      expect([after.failed, after.sent], "typing-clears-failure-and-wait").toEqual([null, null]);

    if (act.op === "leave")
      expect([after.draft, after.failed, after.sent], "leaving-is-clean").toEqual([
        null,
        null,
        null,
      ]);

    if (act.op === "pick" && before.driving.includes(act.tabId))
      expect(after.picking, "driven-tab-refuses-pick").toEqual(before.picking);

    if (act.op === "cancel") expect(after.picking, "cancel-ends-pick").toEqual(null);

    if (landed?.kind === "pickEnd") {
      const own = before.picking?.attempt === landed.attempt;

      // A pick's end ends its own pick; an older pick's late end leaves a newer one on.
      expect(after.picking, "pick-end-ends-only-its-own").toEqual(own ? null : before.picking);
    }

    if (landed?.kind !== "answer" || act.op !== "land") return;
    const sent = before.sent;

    // An answer to a ↵ the bar no longer waits on (left, retyped, resent) changes nothing.
    if (sent?.attempt !== landed.attempt) {
      expect(after, "late-answer-changes-nothing").toEqual(before);

      return;
    }

    expect(after.sent, "answer-ends-wait").toEqual(null);

    if (sent.on !== targetOf(before)) return;

    if (act.ok)
      expect([after.adding, after.draft, after.failed], "accepted-answer-cleans-bar").toEqual([
        false,
        null,
        null,
      ]);
    else expect(after.failed, "refused-answer-marks-bar").toEqual(sent.on);
  },
  check(w) {
    const c = w.snapshots.bar.bar;
    const target = targetOf(c);

    expect(c.draft === null || c.draft.on === target, "draft-belongs-to-target").toEqual(true);
    expect(c.failed === null || c.failed === target, "failure-belongs-to-target").toEqual(true);
    expect(c.picking === null || c.picking.on === c.active, "pick-only-in-active-tab").toEqual(
      true
    );
    expect(
      c.picking === null || !c.driving.includes(c.picking.on),
      "pick-never-in-driven-tab"
    ).toEqual(true);
  },
});
