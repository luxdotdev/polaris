import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { expect, test } from "bun:test";
import { PanelView, panelViewOf } from "./panelView.ts";
import {
  LanguagePanelState,
  LanguageTooling,
  languageStore,
  panelEdited,
  panelRows,
  setTooling,
  waitsOnReady,
  type LanguageRow,
  type LanguageViewState,
} from "./state.ts";

const ROWS: readonly LanguageRow[] = [{ label: "order.ts:4", detail: "TypeScript" }];

const TOOLING = {
  NoTooling: LanguageTooling.NoTooling({ fact: "Language tooling isn't available on this host." }),
  Checking: LanguageTooling.Checking(),
  NeedsTrust: LanguageTooling.NeedsTrust(),
  Failed: LanguageTooling.Failed(),
  Synchronizing: LanguageTooling.Synchronizing(),
  Ready: LanguageTooling.Ready({ providers: ["typescript-language-server"], methods: [] }),
} as const;

const panelOf = (panel: string, rows: boolean): LanguagePanelState => {
  const list = rows ? ROWS : [];

  if (panel === "closed") return LanguagePanelState.Closed();

  if (panel === "notice") return LanguagePanelState.Notice({ title: "Completion", rows: list });

  if (panel === "loading" || panel === "waiting" || panel === "answered" || panel === "stale")
    return LanguagePanelState.Query({ title: "References", phase: panel, rows: list });
  throw new Error(panel);
};

const DOMAIN = {
  tooling: ["NoTooling", "Checking", "NeedsTrust", "Failed", "Synchronizing", "Ready"],
  panel: ["closed", "loading", "waiting", "answered", "stale", "notice"],
  rows: [false, true],
} as const;

test("the panel shows each state exactly when the tooling and the panel say so", () => {
  forEveryCombination(DOMAIN, ({ tooling, panel, rows }) => {
    const view = panelViewOf(TOOLING[tooling], panelOf(panel, rows));
    const is = (tag: PanelView["_tag"]) => Predicate.isTagged(view, tag);
    const away = tooling === "NoTooling" || tooling === "NeedsTrust" || tooling === "Failed";

    expect(is("Closed")).toBe(panel === "closed");
    expect(is("Notice")).toBe(panel === "notice");
    // A waiting query spins only while a provider may still come; otherwise it says why not.
    expect(is("Unavailable")).toBe(panel === "waiting" && away);
    expect(is("Loading")).toBe(panel === "loading" || (panel === "waiting" && !away));
    // "No results" only for a real answer with nothing in it, never while waiting or after an edit.
    expect(is("Empty")).toBe(panel === "answered" && !rows);
    expect(is("Rows")).toBe(panel === "answered" && rows);
    expect(is("Stale")).toBe(panel === "stale");
  });
});

test("the tooling's reason is the line a waiting query shows", () => {
  const why = (tooling: LanguageTooling) =>
    PanelView.$match(panelViewOf(tooling, panelOf("waiting", false)), {
      Unavailable: ({ why }) => why,
      Closed: () => null,
      Loading: () => null,
      Rows: () => null,
      Empty: () => null,
      Stale: () => null,
      Notice: () => null,
    });

  expect(why(TOOLING.NoTooling)).toBe("Language tooling isn't available on this host.");
  expect(why(TOOLING.NeedsTrust)).toMatch(/^Language tooling needs trust\./);
  expect(why(TOOLING.Failed)).toMatch(/^Language tooling is unavailable\./);
});

const ACTIONS = ["edited", "tooling", "same providers", "answer"] as const;

const apply = (action: (typeof ACTIONS)[number], tooling: LanguageTooling) => {
  if (action === "edited") panelEdited("a");
  else if (action === "tooling") setTooling("a", tooling);
  else if (action === "same providers") setTooling("a", tooling, true);
  else panelRows("a", ROWS);
};

test("each writer leaves the panel in a state it can leave", () => {
  forEveryCombination(
    { ...DOMAIN, next: DOMAIN.tooling, action: ACTIONS },
    ({ tooling, panel, rows, next, action }) => {
      const before = panelOf(panel, rows);

      const file: LanguageViewState = {
        language: "typescript",
        manual: null,
        tooling: TOOLING[tooling],
        panel: before,
      };

      languageStore.setState({ files: { a: file } });
      apply(action, TOOLING[next]);
      const after = languageStore.getState().files.a;

      if (after === undefined) throw new Error("the file went");
      const tag = after.panel._tag;
      const phase = Predicate.isTagged(after.panel, "Query") ? after.panel.phase : null;

      // A notice never outlives an edit, and an edit never leaves a query's old answer up.
      expect(action === "edited" && tag === "Notice").toBe(false);
      expect(action === "edited" && panel !== "closed" && panel !== "notice").toBe(
        phase === "stale" && action === "edited"
      );
      // New tooling leaves an open query waiting, so it asks again once ready; the same keeps it.
      expect(action === "tooling" && panel !== "closed" && panel !== "notice").toBe(
        phase === "waiting" && action === "tooling"
      );
      expect(action === "same providers" ? after.panel : before).toEqual(before);
      // Only waiting under ready tooling asks the query again.
      expect(waitsOnReady(after)).toBe(
        phase === "waiting" && Predicate.isTagged(after.tooling, "Ready")
      );
      expect(tag === "Closed").toBe(
        panel === "closed" || (action === "edited" && panel === "notice")
      );
    }
  );
  languageStore.setState({ files: {} });
});
