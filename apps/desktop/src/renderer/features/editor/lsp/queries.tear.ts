/**
 * The results panel (04-12) under interleavings: a query asked, the tooling swapped or checked
 * again, the document edited, the panel closed, and the provider's answers in any order. Only the
 * live request's answer lands, and a query waiting under ready tooling is always asked again.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { EditorLanguageCoordinator } from "./integration.ts";
import { LanguageQueries } from "./queries.ts";
import {
  LanguagePanelState,
  LanguageTooling,
  languageStore,
  panelEdited,
  setTooling,
} from "./state.ts";

const KEY = "a";

type ToolingTag = "Checking" | "Failed" | "Ready";

const toolingOf = (tag: ToolingTag, provider: number): LanguageTooling =>
  ({
    Ready: () => LanguageTooling.Ready({ providers: [`server-${provider}`], methods: [] }),
    Failed: () => LanguageTooling.Failed(),
    Checking: () => LanguageTooling.Checking(),
  })[tag]();

interface Call {
  readonly answer: (ok: boolean) => void;
}

/** The one file's entry, as much of it as a references query reads. */
interface Entry {
  providerSignature: string;
  version: number;
  readonly calls: Call[];
}

interface App {
  readonly queries: LanguageQueries;
  readonly entry: Entry;
  provider: number;
}

type Act =
  | { readonly op: "ask" }
  | { readonly op: "tooling"; readonly tag: ToolingTag }
  | { readonly op: "same" }
  | { readonly op: "edit" }
  | { readonly op: "close" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean };

interface Snap {
  /** The panel's query phase, or "closed". */
  readonly phase: string;
  readonly rows: number;
  readonly calls: number;
}

const entryOf = (entry: Entry) => ({
  get providerSignature() {
    return entry.providerSignature;
  },
  read: () => ({ doc: "doc", version: entry.version }),
  input: { view: { state: { selection: { main: { head: 0 } } } } },
  features: {
    references: () =>
      new Promise<never[]>((resolve, reject) =>
        entry.calls.push({
          answer: (ok) => (ok ? resolve([]) : reject(new Error("The server went away."))),
        })
      ),
  },
});

/** Lets an answer run through the query's awaits to the store. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const panel = host<App, Act, null, Snap>({
  open() {
    const entry: Entry = { providerSignature: "server-0", version: 0, calls: [] };
    const fake = entryOf(entry);

    // SAFETY: a references query reads only `get` and the entry fields `entryOf` gives.
    const coordinator: EditorLanguageCoordinator = { get: () => fake } as never;

    languageStore.setState({
      files: {
        [KEY]: {
          language: "typescript",
          manual: null,
          tooling: toolingOf("Ready", 0),
          panel: LanguagePanelState.Closed(),
        },
      },
    });

    return { queries: new LanguageQueries(coordinator), entry, provider: 0 };
  },
  async act(app, a) {
    switch (a.op) {
      case "ask":
        void app.queries.run(KEY, "references");
        break;
      case "tooling":
        // A swap (Trust, a restart, a check again) brings other providers.
        app.provider += 1;
        app.entry.providerSignature = `server-${app.provider}`;
        setTooling(KEY, toolingOf(a.tag, app.provider));
        break;
      case "same": {
        const tooling = languageStore.getState().files[KEY]?.tooling;

        if (tooling !== undefined) setTooling(KEY, tooling, true);

        break;
      }

      case "edit":
        app.entry.version += 1;
        panelEdited(KEY);
        break;
      case "close":
        app.queries.close(KEY);
        break;
      case "reply":
        app.entry.calls.splice(a.index, 1)[0]?.answer(a.ok);
        break;
    }

    await flush();

    return null;
  },
  observe: (app) => {
    const shown = languageStore.getState().files[KEY]?.panel ?? LanguagePanelState.Closed();

    return LanguagePanelState.$match(shown, {
      Closed: () => ({ phase: "closed", rows: 0, calls: app.entry.calls.length }),
      Notice: () => ({ phase: "notice", rows: 0, calls: app.entry.calls.length }),
      Query: ({ phase, rows }) => ({ phase, rows: rows.length, calls: app.entry.calls.length }),
    });
  },
  close(app) {
    app.queries.unwatch();
    languageStore.setState({ files: {} });
  },
});

type Phase = "closed" | "loading" | "waiting" | "answered" | "stale";

interface State {
  phase: Phase;
  rows: number;
  ready: boolean;
  /** The query asked last, until the panel closes: a ready provider is asked it again. */
  asked: boolean;
  calls: number[];
  live: number | null;
  next: number;
}

/** New providers never answer an old request, so an open query waits, asked again once ready. */
const retool = (s: State, tag: ToolingTag) => {
  const open = s.phase !== "closed";

  s.ready = tag === "Ready";
  s.live = null;

  if (open) {
    s.phase = "waiting";
    s.rows = 0;
  }

  if (open && s.ready && s.asked) ask(s);
};

/** Only the live request's answer lands: an empty one reads No results, a failure one row. */
const answer = (s: State, index: number, ok: boolean) => {
  const [token] = s.calls.splice(index, 1);

  if (token === undefined || token !== s.live) return;
  s.phase = "answered";
  s.rows = ok ? 0 : 1;
  s.live = null;
};

const ask = (s: State) => {
  s.asked = true;
  s.phase = "loading";
  s.rows = 0;
  s.live = ++s.next;
  s.calls.push(s.live);
};

export default test<Act, State, { panel: typeof panel }>({
  id: "editor-language-panel-queries",
  maxSteps: 14,
  hosts: { panel },
  state: () => ({
    phase: "closed",
    rows: 0,
    ready: true,
    asked: false,
    calls: [],
    live: null,
    next: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "ask" }, 2),
      choice<Act>({ op: "tooling", tag: "Ready" }, 2),
      choice<Act>({ op: "tooling", tag: "Checking" }),
      choice<Act>({ op: "tooling", tag: "Failed" }),
      choice<Act>({ op: "same" }),
      choice<Act>({ op: "edit" }),
      choice<Act>({ op: "close" }),
    ];

    for (let index = 0; index < w.state.calls.length; index++) {
      out.push(choice<Act>({ op: "reply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, ok: false }));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;
    const open = s.phase !== "closed";

    if (a.op === "ask") ask(s);
    else if (a.op === "tooling") retool(s, a.tag);
    else if (a.op === "reply") answer(s, a.index, a.ok);
    else if (a.op === "edit") {
      s.live = null;

      if (open) {
        s.phase = "stale";
        s.rows = 0;
      }
    } else if (a.op === "close") {
      s.phase = "closed";
      s.rows = 0;
      s.asked = false;
      s.live = null;
    }

    w.hosts.panel.send(a);
  },
  check(w) {
    const snap = w.snapshots.panel;
    const s = w.state;

    expect(snap.calls, "each-ask-reaches-the-provider-once").toEqual(s.calls.length);
    expect(snap.phase, "the-panel-follows-the-live-request").toEqual(s.phase);
    expect(snap.rows, "only-the-live-answer-lists-rows").toEqual(s.rows);
    expect(
      snap.phase === "waiting" && s.ready,
      "ready-tooling-never-leaves-a-query-waiting"
    ).toEqual(false);
  },
});
