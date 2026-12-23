import "../../../../test/dom.testing.ts";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { openFile } from "../../api.ts";
import { createFakeFiles } from "../../files/fake.ts";
import { fileKey, memoryKeyValue, workspaceKey } from "../../model/drafts.ts";
import { pinFile, setMarkdownLocked, startEditor, stopEditor } from "../../runtime/actions.ts";
import { configureEditor, resetBuffers, whenLoaded } from "../../runtime/buffers.ts";
import {
  activateTab,
  closeTab,
  emptyTabs,
  lockMarkdown,
  openMarkdown,
  openTab,
  pinTab,
  showing,
  type TabSet,
} from "../../model/tabs.ts";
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

/** What the runtime's opens, picks and cycles do: change the tabs and mark them as shown. */
const showFiles = (change: (set: TabSet) => TabSet) => setFiles((s) => showing(change(s)));

const diffs = () => diffTabStore.getState().workspaces[KEY] ?? { tabs: [], active: null };

const logs = () => logTabStore.getState().workspaces[KEY] ?? { tabs: [], active: null };

const STEPS = {
  "open a": () => showFiles((s) => openTab(s, "/repo/a.ts", false)),
  "preview b": () => showFiles((s) => openTab(s, "/repo/b.ts", true)),
  "select a": () => showFiles((s) => activateTab(s, "/repo/a.ts")),
  "close a": () => setFiles((s) => closeTab(s, "/repo/a.ts")),
  "pin b": () => setFiles((s) => pinTab(s, "/repo/b.ts")),
  "markdown a": () => showFiles((s) => openMarkdown(s, "/repo/a.ts")),
  "lock markdown": () => setFiles((s) => lockMarkdown(s, true)),
  "diff x": () => openDiff(target("x.ts"), true),
  "diff y": () => openDiff(target("y.ts"), true),
  "select diff x": () => activateDiffTab(HOST, WS, "diff:unstaged:/repo/x.ts"),
  "close diff x": () => closeDiffTab(HOST, WS, "diff:unstaged:/repo/x.ts"),
  log: () => showLogTab(scope, "TypeScript", WS),
  "close log": () => closeLogTab(HOST, WS, logTabId(scope)),
} as const;

const NAMES = [
  "open a",
  "preview b",
  "select a",
  "close a",
  "pin b",
  "markdown a",
  "lock markdown",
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

afterEach(() => {
  // The Editor one test starts would otherwise serve the next test file.
  stopEditor();
  resetBuffers();
  configureEditor(null);
  reset();
});

describe("which tab's body shows (04-10)", () => {
  test("closing a background file tab keeps the diff being read", () => {
    showFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
    openDiff(target("x.ts"), true);

    setFiles((s) => closeTab(s, "/repo/a.ts"));

    expect(diffs().active).toBe("diff:unstaged:/repo/x.ts");
  });

  test("closing the hidden active file tab keeps the diff being read", () => {
    showFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
    openDiff(target("x.ts"), true);

    setFiles((s) => closeTab(s, "/repo/b.ts"));

    expect(diffs().active).toBe("diff:unstaged:/repo/x.ts");
  });

  test("closing a background file tab keeps the log being read", () => {
    showFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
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
      showFiles((s) => openTab(openTab(s, "/repo/a.ts", false), "/repo/b.ts", false));
      openDiff(target("x.ts"), true);

      showFiles(show);

      expect(diffs().active).toBeNull();
    }
  });

  test("reopening the hidden active preview file as pinned shows it over the diff", () => {
    showFiles((s) => openTab(s, "/repo/a.ts", true));
    openDiff(target("x.ts"), true);

    showFiles((s) => openTab(s, "/repo/a.ts", false));

    expect(diffs().active).toBeNull();
    expect(files().tabs).toEqual([{ path: "/repo/a.ts", preview: false }]);
  });

  test("pinning a tab or locking the Markdown preview keeps the diff and the log being read", () => {
    showFiles((s) => openMarkdown(openTab(s, "/repo/a.ts", true), "/repo/a.ts"));
    openDiff(target("x.ts"), true);

    setFiles((s) => pinTab(s, "/repo/a.ts"));
    setFiles((s) => lockMarkdown(s, true));

    expect(diffs().active).toBe("diff:unstaged:/repo/x.ts");

    closeDiffTab(HOST, WS, "diff:unstaged:/repo/x.ts");
    showLogTab(scope, "TypeScript", WS);
    setFiles((s) => lockMarkdown(s, false));

    expect(logs().active).toBe(logTabId(scope));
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

  test("the Editor's own open marks a reopen as shown; its pin and lock don't", async () => {
    const path = "/repo/a.ts";
    startEditor({
      files: createFakeFiles({ [HOST]: { [path]: "export {};" } }),
      kv: memoryKeyValue(),
      prefs: () => ({ vim: false, autosave: false }),
      canWrite: () => true,
      hostLabel: () => "This Mac",
      hostHome: () => null,
    });
    openFile({ hostKey: HOST, workspaceId: WS, path, preview: true });
    await whenLoaded(fileKey(HOST, path));
    openDiff(target("x.ts"), true);

    pinFile(HOST, WS, path);
    setMarkdownLocked(HOST, WS, true);
    expect(diffs().active).toBe("diff:unstaged:/repo/x.ts");

    openFile({ hostKey: HOST, workspaceId: WS, path, preview: false });
    expect(diffs().active).toBeNull();
  });
});
