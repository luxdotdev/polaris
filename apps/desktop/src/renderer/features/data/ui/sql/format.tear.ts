/**
 * Interleaving model (ADR 0143) for a SQL tab's Format (03-9): two tabs typed in and formatted,
 * with results in any order, so a result lands only on its own tab's unchanged text and a problem
 * shows only on the tab it was for.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { editedTab, type FormatResult, formats, formatTab } from "./format.ts";

const TABS = ["a", "b"] as const;

type Tab = (typeof TABS)[number];

const TEXTS = ["select 1", "select )"] as const;

/** What the fake formatter answers: text it can parse comes back uppercased; ")" fails. */
const formatted = (text: string): FormatResult =>
  text.includes(")")
    ? { ok: false, message: `can't format ${text}` }
    : { ok: true, text: text.toUpperCase() };

type Act =
  | { readonly op: "type"; readonly tab: Tab; readonly text: string }
  | { readonly op: "format"; readonly tab: Tab }
  | { readonly op: "answer"; readonly index: number };

interface Call {
  readonly tab: Tab;
  readonly text: string;
  readonly resolve: () => void;
  readonly done: Promise<void>;
}

interface App {
  readonly texts: Record<Tab, string>;
  readonly calls: Call[];
}

type Reply =
  | { readonly kind: "formatting"; readonly tab: Tab; readonly text: string; readonly ran: boolean }
  | { readonly kind: "answered"; readonly tab: Tab; readonly text: string }
  | { readonly kind: "other"; readonly act: Act };

interface Snap {
  readonly inFlight: number;
  readonly texts: Readonly<Record<Tab, string>>;
  readonly problems: Readonly<Record<Tab, string | null>>;
}

const keyOf = (tab: Tab) => `local\u0000s\u0000${tab}`;

const startFormat = (app: App, tab: Tab): Reply => {
  const text = app.texts[tab];
  let ran = false;
  let resolve: () => void = () => undefined;

  const done = formatTab(
    keyOf(tab),
    text,
    (sent) => {
      ran = true;

      return new Promise<FormatResult>((r) => {
        resolve = () => r(formatted(sent));
      });
    },
    () => app.texts[tab],
    (next) => {
      app.texts[tab] = next;
    }
  );

  if (ran) app.calls.push({ tab, text, resolve, done });

  return { kind: "formatting", tab, text, ran };
};

const formatHost = host<App, Act, Reply, Snap>({
  open: () => {
    formats.clear();

    return { texts: { a: "select 1", b: "select 1" }, calls: [] };
  },
  async act(app, a) {
    if (a.op === "format") return startFormat(app, a.tab);

    if (a.op === "type") {
      // As the editor does: the store's text, then the tab's Format hears of it.
      app.texts[a.tab] = a.text;
      editedTab(keyOf(a.tab), a.text);

      return { kind: "other", act: a };
    }

    const [call] = app.calls.splice(a.index, 1);

    if (call === undefined) return { kind: "other", act: a };
    call.resolve();
    await call.done;

    return { kind: "answered", tab: call.tab, text: call.text };
  },
  observe: (app) => ({
    inFlight: app.calls.length,
    texts: { ...app.texts },
    problems: {
      a:
        formats.get(keyOf("a")).value === "failed" ? formats.get(keyOf("a")).context.problem : null,
      b:
        formats.get(keyOf("b")).value === "failed" ? formats.get(keyOf("b")).context.problem : null,
    },
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve();
      await call.done;
    }
  },
});

interface Expected {
  text: string;
  /** The text a run in flight was sent with; null when none runs. */
  running: string | null;
  problem: string | null;
}

interface State {
  tabs: Record<Tab, Expected>;
}

const applyReply = (state: State, r: Reply) => {
  if (r.kind === "other") {
    if (r.act.op !== "type") return;
    const tab = state.tabs[r.act.tab];

    // A problem goes once the text changes; a run in flight is left to find its text gone.
    if (r.act.text !== tab.text) tab.problem = null;
    tab.text = r.act.text;

    return;
  }

  const tab = state.tabs[r.tab];

  if (r.kind === "formatting") {
    expect(r.ran, `format-runs-iff-none-in-flight:${r.tab}`).toEqual(tab.running === null);

    if (r.ran) {
      tab.running = r.text;
      tab.problem = null;
    }

    return;
  }

  tab.running = null;

  // A result counts only for the text it was sent with, still there when it lands.
  if (tab.text !== r.text) return;
  const result = formatted(r.text);

  if (result.ok) tab.text = result.text;
  else tab.problem = result.message;
};

export default test<Act, State, { format: typeof formatHost }>({
  id: "sql-tab-format",
  maxSteps: 14,
  concurrency: 2,
  hosts: { format: formatHost },
  state: () => ({
    tabs: {
      a: { text: "select 1", running: null, problem: null },
      b: { text: "select 1", running: null, problem: null },
    },
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = TABS.flatMap((tab) => [
      ...TEXTS.map((text) => choice<Act>({ op: "type", tab, text }, 2)),
      choice<Act>({ op: "format", tab }, 3),
    ]);

    for (let index = 0; index < w.snapshots.format.inFlight; index++)
      out.push(choice<Act>({ op: "answer", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.format.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: formatHost.act only returns Reply values.
    applyReply(w.state, raw as Reply);
  },
  check(w) {
    const snap = w.snapshots.format;

    for (const tab of TABS) {
      expect(snap.texts[tab], `text-matches-model:${tab}`).toEqual(w.state.tabs[tab].text);
      expect(snap.problems[tab], `problem-only-on-its-own-tab:${tab}`).toEqual(
        w.state.tabs[tab].problem
      );
    }
  },
});
