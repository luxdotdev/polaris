import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { workspaceKey } from "../../model/drafts.ts";
import { activateTab, closeTab, emptyTabs, openTab, type TabSet } from "../../model/tabs.ts";
import { editorStore } from "../../runtime/store.ts";
import { closeLogTab, logTabId, logTabStore, showLogTab } from "../../status/logTabs.ts";
import type { LogScope } from "../../status/log.ts";
import { checkout, HOST, workspaceId as WS } from "../../status/fixtures.testing.ts";
import type { DiffTarget } from "../model/target.ts";
import { activateDiffTab, closeDiffTab, diffTabStore, openDiff } from "./tabs.ts";

const KEY = workspaceKey(HOST, WS);

const target = (name: string): DiffTarget => ({
  hostKey: HOST,
  workspaceId: WS,
  toplevel: "/repo",
  path: `/repo/${name}`,
  repoPath: name,
  origRepoPath: null,
  side: "unstaged",
  git: "modified",
});

const scope: LogScope = { hostKey: HOST, checkout, providerId: "ts" };

const files = (): TabSet => editorStore.getState().tabs[KEY] ?? emptyTabs;

const setFiles = (change: (set: TabSet) => TabSet) =>
  editorStore.setState((s) => ({ tabs: { ...s.tabs, [KEY]: change(files()) } }));

const diffs = () => diffTabStore.getState().workspaces[KEY] ?? { tabs: [], active: null };

const logs = () => logTabStore.getState().workspaces[KEY] ?? { tabs: [], active: null };

const STEPS = {
  "open a": () => setFiles((s) => openTab(s, "/repo/a.ts", false)),
  "open b": () => setFiles((s) => openTab(s, "/repo/b.ts", false)),
  "select a": () => setFiles((s) => activateTab(s, "/repo/a.ts")),
  "close a": () => setFiles((s) => closeTab(s, "/repo/a.ts")),
  "diff x": () => openDiff(target("x.ts"), true),
  "diff y": () => openDiff(target("y.ts"), true),
  "select diff x": () => activateDiffTab(HOST, WS, "diff:unstaged:/repo/x.ts"),
  "close diff x": () => closeDiffTab(HOST, WS, "diff:unstaged:/repo/x.ts"),
  log: () => showLogTab(scope, "TypeScript", WS),
  "close log": () => closeLogTab(HOST, WS, logTabId(scope)),
} as const;

const NAMES = [
  "open a",
  "open b",
  "select a",
  "close a",
  "diff x",
  "diff y",
  "select diff x",
  "close diff x",
  "log",
  "close log",
] satisfies ReadonlyArray<keyof typeof STEPS>;

const reset = () => {
  editorStore.setState({ tabs: {} });
  diffTabStore.setState({ workspaces: {} });
  logTabStore.setState({ workspaces: {} });
};

afterEach(reset);

describe("which tab's body shows (04-10)", () => {
  test("closing a background file tab keeps the diff being read", () => {
    setFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
    openDiff(target("x.ts"), true);

    setFiles((s) => closeTab(s, "/repo/a.ts"));

    expect(diffs().active).toBe("diff:unstaged:/repo/x.ts");
  });

  test("closing the hidden active file tab keeps the diff being read", () => {
    setFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
    openDiff(target("x.ts"), true);

    setFiles((s) => closeTab(s, "/repo/b.ts"));

    expect(diffs().active).toBe("diff:unstaged:/repo/x.ts");
  });

  test("closing a background file tab keeps the log being read", () => {
    setFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
    showLogTab(scope, "TypeScript", WS);

    setFiles((s) => closeTab(s, "/repo/a.ts"));

    expect(logs().active).toBe(logTabId(scope));
  });

  test("opening or reopening a file, or picking another, shows it over a diff", () => {
    for (const show of [
      (s: TabSet) => openTab(s, "/repo/c.ts", true),
      (s: TabSet) => openTab(s, "/repo/b.ts", false),
      (s: TabSet) => activateTab(s, "/repo/a.ts"),
    ]) {
      reset();
      setFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
      openDiff(target("x.ts"), true);

      setFiles(show);

      expect(diffs().active).toBeNull();
    }
  });

  test("after any three steps, one body shows exactly when a tab is open, never a diff and a log at once", () => {
    forEveryCombination({ one: NAMES, two: NAMES, three: NAMES }, ({ one, two, three }) => {
      reset();

      for (const step of [one, two, three]) STEPS[step]();

      const d = diffs();
      const l = logs();
      const open = files().tabs.length + d.tabs.length + l.tabs.length > 0;
      const shown = files().tabs.length > 0 || d.active !== null || l.active !== null;

      expect(d.active !== null && l.active !== null).toBe(false);
      expect(shown).toBe(open);

      if (d.active !== null) expect(d.tabs.some((t) => t.id === d.active)).toBe(true);

      if (l.active !== null) expect(l.tabs.some((t) => t.id === l.active)).toBe(true);
    });
  });
});
