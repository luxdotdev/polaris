import "../../../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { LanguageFormatterSelection } from "@polaris/protocol";
import type { FormattingPort } from "../formatting/index.ts";
import { createFakeFiles, type FakeFiles } from "../files/fake.ts";
import type { EditorFiles } from "../files/port.ts";
import {
  fileKey,
  type KeyValue,
  memoryKeyValue,
  workspaceKey,
  writeDraft,
} from "../model/drafts.ts";
import type { GroupStore } from "../refactors/group.ts";
import { memoryGroups } from "../refactors/storage.ts";
import { activateTab, answerClose, closeTab, loadTab, openMarkdownPreview } from "./actions.ts";
import { configureEditor, hasUnsaved, resetBuffers, viewOf, whenLoaded } from "./buffers.ts";
import { editorStore, tabsOf } from "./store.ts";

const HOST = "fake";

const WS = "fixture";

const A = "/fixture/a.md";

const B = "/fixture/b.md";

const KEY = workspaceKey(HOST, WS);

/** The unsaved text; already as the fake formatter leaves it. */
const DIRTY = "# Dirty A";

const formatting: FormattingPort = {
  settings: async () => ({
    formatOnSave: true,
    formatter: LanguageFormatterSelection.cases.Provider.make({ providerId: "fake" }),
  }),
  format: async (snapshot) => snapshot.text,
  failure: () => {},
};

let files: FakeFiles;

let kv: KeyValue;

/** A step held until the test lets it go; `entered` settles once the close has reached it. */
const heldStep = () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();

  return {
    entered: entered.promise,
    open: () => gate.resolve(),
    pass: () => {
      entered.resolve();

      return gate.promise;
    },
  };
};

const configure = (
  parts: {
    readonly files?: Partial<EditorFiles>;
    readonly formatting?: Partial<FormattingPort>;
    readonly groups?: GroupStore;
  } = {}
) =>
  configureEditor({
    files: { ...files, ...parts.files },
    formatting: { ...formatting, ...parts.formatting },
    groups: parts.groups,
    kv,
    prefs: () => ({ vim: false, autosave: false }),
    canWrite: () => true,
    hostLabel: () => "Fake Host",
    hostHome: () => null,
  });

/** A's Markdown preview, its only tab, beside B. */
const showPreview = () =>
  editorStore.setState({
    tabs: {
      [KEY]: {
        tabs: [
          { path: A, preview: false, view: "markdown", locked: false },
          { path: B, preview: false },
        ],
        active: A,
        activeView: "markdown",
      },
    },
    closing: null,
  });

const openDirty = async () => {
  loadTab(HOST, WS, A);
  await whenLoaded(fileKey(HOST, A));
  const view = viewOf(fileKey(HOST, A));

  if (view === null) throw new Error("A has no editor");
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: DIRTY } });
};

/** A's edits from an earlier run, whose editor hasn't loaded yet. */
const keepDraft = async () => {
  const read = await files.read({ hostKey: HOST, root: "/fixture", path: A });

  if (read.kind !== "text") throw new Error("A has no text");
  writeDraft(kv, { hostKey: HOST, path: A, text: DIRTY, base: read.version });
};

const setTabs = (change: "reopen" | "shared") => {
  const set = tabsOf(editorStore.getState(), KEY);

  const tabs =
    change === "reopen"
      ? set.tabs.map((tab) => ({ ...tab }))
      : [...set.tabs, { path: A, preview: false }];

  editorStore.setState({ tabs: { [KEY]: { ...set, tabs } } });
};

/** What the user does while the close waits. */
const CHANGES = {
  follow: () => {
    activateTab(HOST, WS, B);
    openMarkdownPreview(HOST, WS);
  },
  reopen: () => setTabs("reopen"),
  shared: () => setTabs("shared"),
  none: () => {},
};

const previewPath = () =>
  tabsOf(editorStore.getState(), KEY).tabs.find((tab) => tab.view === "markdown")?.path;

beforeEach(() => {
  files = createFakeFiles({ [HOST]: { [A]: "# Original A", [B]: "# B" } });
  kv = memoryKeyValue();
});

afterEach(() => {
  resetBuffers();
  configureEditor(null);
  editorStore.setState({ tabs: {}, closing: null, active: null });
});

const PHASES = ["load", "format", "write"] as const;

test.each(
  PHASES.flatMap((phase) => [
    [phase, "follow", B] as const,
    [phase, "reopen", A] as const,
    [phase, "none", undefined] as const,
  ])
)(
  "Save held at %s, then %s: only the tab that was asked about closes",
  async (phase, change, preview) => {
    const step = heldStep();
    const holding = async (at: (typeof PHASES)[number]) => (at === phase ? step.pass() : undefined);
    configure({
      files: {
        read: async (...input) => {
          if (input[0].path === A) await holding("load");

          return files.read(...input);
        },
        write: async (...input) => {
          await holding("write");

          return files.write(...input);
        },
      },
      formatting: {
        format: async (snapshot) => {
          await holding("format");

          return snapshot.text;
        },
      },
    });

    if (phase === "load") await keepDraft();
    else await openDirty();
    showPreview();
    closeTab(HOST, WS, "markdown-preview");
    expect(editorStore.getState().closing?.path).toBe(A);

    const pending = answerClose("save");
    await step.entered;
    CHANGES[change]();
    step.open();
    await pending;

    expect(previewPath()).toBe(preview);
    expect(files.text(HOST, A)).toBe(DIRTY);
  }
);

test.each([...PHASES])(
  "a refused save held at %s keeps the tab and its unsaved text",
  async (phase) => {
    const step = heldStep();
    const holding = async (at: (typeof PHASES)[number]) => (at === phase ? step.pass() : undefined);
    configure({
      files: {
        read: async (...input) => {
          if (input[0].path === A) await holding("load");

          return files.read(...input);
        },
        write: async () => {
          await holding("write");
          throw new Error("The disk is full");
        },
      },
      formatting: {
        format: async (snapshot) => {
          await holding("format");

          return snapshot.text;
        },
      },
    });

    if (phase === "load") await keepDraft();
    else await openDirty();
    showPreview();
    closeTab(HOST, WS, "markdown-preview");

    const pending = answerClose("save");
    await step.entered;
    step.open();
    await pending;

    expect(previewPath()).toBe(A);
    expect(viewOf(fileKey(HOST, A))?.state.sliceDoc()).toBe(DIRTY);
    expect(hasUnsaved(HOST, A)).toBe(true);
    expect(files.text(HOST, A)).toBe("# Original A");
  }
);

/** Refactor groups whose first listing, once armed, waits; discarding reads them before it drops anything. */
const heldGroups = (step: ReturnType<typeof heldStep>, refused: boolean) => {
  const kept = memoryGroups();
  let armed = false;

  const groups: GroupStore = {
    ...kept,
    list: async () => {
      if (armed) {
        await step.pass();

        if (refused) throw new Error("Durable intervention failed");
      }

      return kept.list();
    },
  };

  return {
    groups,
    arm: () => {
      armed = true;
    },
  };
};

test.each([
  ["follow", B, true],
  ["reopen", A, true],
  ["shared", A, true],
  ["none", undefined, false],
] as const)(
  "Don't save held, then %s: edits go only with the tab that was asked about",
  async (change, preview, unsaved) => {
    const step = heldStep();
    const { groups, arm } = heldGroups(step, false);
    configure({ groups });
    await openDirty();
    showPreview();
    closeTab(HOST, WS, "markdown-preview");
    arm();

    const pending = answerClose("discard");
    await step.entered;
    expect(previewPath()).toBe(A);
    CHANGES[change]();
    step.open();
    await pending;

    expect(previewPath()).toBe(preview);
    expect(hasUnsaved(HOST, A)).toBe(unsaved);
    expect(files.text(HOST, A)).toBe("# Original A");
  }
);

test("a discard that fails says so and keeps the tab and its unsaved text", async () => {
  const step = heldStep();
  const { groups, arm } = heldGroups(step, true);
  configure({ groups });
  await openDirty();
  showPreview();
  closeTab(HOST, WS, "markdown-preview");
  arm();

  const pending = answerClose("discard");
  await step.entered;
  step.open();

  await Promise.resolve(expect(pending).rejects.toThrow("Durable intervention failed"));
  expect(previewPath()).toBe(A);
  expect(hasUnsaved(HOST, A)).toBe(true);
});
