/**
 * Interleaving model (ADR 0143) for the Browser tab's toolbar (01-4): main's folds, typing, ↵ and
 * picks in any order, with each ↵ answer and each pick's end landing late, after the bar moved on.
 */
import { createMachineStore } from "@polaris/view-state";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { BrowserTabId } from "../../../shared/browserContract.ts";
import { type BarContext, barMachine, type BarTarget, targetOf } from "./bar.ts";

// SAFETY: model ids.
const A = "a" as BrowserTabId;

// SAFETY: model ids.
const B = "b" as BrowserTabId;

const TABS = [A, B] as const;

const KEY = "session";

type Pending =
  | { readonly kind: "answer"; readonly on: BarTarget }
  | { readonly kind: "pickEnd"; readonly on: BrowserTabId };

interface App {
  readonly store: ReturnType<typeof createMachineStore<typeof barMachine>>;
  readonly pending: Pending[];
}

type Act =
  | { readonly op: "activate"; readonly tabId: BrowserTabId | null; readonly driving: boolean }
  | { readonly op: "add" }
  | { readonly op: "edit" }
  | { readonly op: "leave" }
  | { readonly op: "submit" }
  | { readonly op: "pick" }
  | { readonly op: "land"; readonly index: number; readonly ok: boolean };

type Reply =
  | {
      readonly kind: "landed";
      readonly what: Pending;
      readonly ok: boolean;
      readonly before: BarContext;
      readonly after: BarContext;
    }
  | { readonly kind: "other" };

const context = (app: App) => app.store.get(KEY).context;

const land = (app: App, index: number, ok: boolean): Reply => {
  const [what] = app.pending.splice(index, 1);

  if (what === undefined) return { kind: "other" };
  const before = context(app);

  if (what.kind === "answer") app.store.send(KEY, { type: "answered", on: what.on, ok });
  else app.store.send(KEY, { type: "pick.end", tabId: what.on });

  return { kind: "landed", what, ok, before, after: context(app) };
};

const run = (app: App, a: Act): Reply => {
  const now = context(app);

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
    case "submit":
      // ↵ sends the draft to the target it was typed for, as the URL bar does.
      if (now.draft !== null) app.pending.push({ kind: "answer", on: now.draft.on });
      break;
    case "pick":
      if (now.active !== null) {
        app.store.send(KEY, { type: "pick.start", tabId: now.active });
        app.pending.push({ kind: "pickEnd", on: now.active });
      }

      break;
  }

  return { kind: "other" };
};

interface Snap {
  readonly bar: BarContext;
  readonly pending: number;
}

const barHost = host<App, Act, Reply, Snap>({
  open: () => ({ store: createMachineStore(barMachine), pending: [] }),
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
      choice<Act>({ op: "pick" }, 2),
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
    const r = raw as Reply;

    if (r.kind !== "landed") return;
    const { what, before, after } = r;

    // An answer for a target the bar has left (another tab, or the + bar closed) changes nothing.
    if (what.kind === "answer" && targetOf(before) !== what.on)
      expect(after, "late-answer-changes-nothing").toEqual(before);

    // A pick's end touches only its own pick: a newer one in another tab stays on.
    if (what.kind === "pickEnd" && before.picking !== what.on)
      expect(after.picking, "late-pick-end-keeps-newer-pick").toEqual(before.picking);
  },
  check(w) {
    const c = w.snapshots.bar.bar;
    const target = targetOf(c);

    expect(c.draft === null || c.draft.on === target, "draft-belongs-to-target").toEqual(true);
    expect(c.failed === null || c.failed === target, "failure-belongs-to-target").toEqual(true);
    expect(c.picking === null || c.picking === c.active, "pick-only-in-active-tab").toEqual(true);
  },
});
