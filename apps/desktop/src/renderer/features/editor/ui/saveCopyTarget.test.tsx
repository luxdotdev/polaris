import "../../../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import * as P from "@polaris/protocol";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { mountApp } from "../../save-copy/fixtures.testing.tsx";
import { standInBridge } from "../../bridge.ts";
import { resetSaveCopy } from "../../save-copy/store.ts";
import { openFile } from "../api.ts";
import { stopEditor } from "../runtime/actions.ts";
import { configureEditor, resetBuffers } from "../runtime/buffers.ts";
import { closeLogTab, logTabId, showLogTab } from "../status/logTabs.ts";
import { Tree } from "../explorer/ui/Tree.tsx";
import { EditorPane } from "./EditorPane.tsx";

const WORKSPACE = "w-1";

const FILE = "/home/sam/repo/trace.ts";

const SCOPE = {
  hostKey: "pi",
  checkout: P.LanguageCheckout.cases.Workspace.make({
    workspaceId: P.WorkspaceId.make(WORKSPACE),
    path: "/home/sam/repo",
  }),
  providerId: "typescript",
};

const SAVE_COPY = {
  code: "KeyS",
  metaKey: true,
  ctrlKey: false,
  altKey: false,
  shiftKey: true,
  typing: false,
};

let bridge: FakeBridge;

const GONE = { ok: false, error: { code: "NotConnected", message: "The test is over" } } as const;

/** The stats the open file still waits on; each is refused once its Editor is gone. */
const unanswered: Array<(answer: typeof GONE) => void> = [];

beforeEach(() => {
  // EditorPane starts the Editor once per window: an earlier file's Editor would serve this one.
  stopEditor();
  resetBuffers();
  configureEditor(null);
  bridge = installFakeBridge();
  // The file stays loading: what's under test is which tab is on top, not its contents.
  bridge.answer("files.stat", () => new Promise((resolve) => void unanswered.push(resolve)));
});

afterEach(() => {
  closeLogTab("pi", WORKSPACE, logTabId(SCOPE));
  resetSaveCopy();
  cleanup();
  // The Editor EditorPane started here would serve later files; pagehide drops its bindings.
  globalThis.dispatchEvent(new Event("pagehide"));
  stopEditor();
  resetBuffers();
  configureEditor(null);

  for (const answer of unanswered.splice(0)) answer(GONE);
  standInBridge(null);
});

test("⇧⌘S and the palette save the shown file, never one hidden under a log", async () => {
  const { commands } = mountApp(
    <EditorPane hostKey="pi" workspaceId={WORKSPACE} root="/home/sam/repo" />
  );

  act(() => openFile({ hostKey: "pi", workspaceId: WORKSPACE, path: FILE }));
  await waitFor(() => expect(commands.enabled("editor.saveCopy")).toBe(true));

  act(() => showLogTab(SCOPE, "TypeScript", WORKSPACE));
  expect(commands.enabled("editor.saveCopy")).toBe(false);
  expect(commands.palette().some((row) => row.id === "editor.saveCopy")).toBe(false);
  act(() => void commands.handleKey(SAVE_COPY));
  expect(bridge.sent("files.saveCopy")).toEqual([]);

  act(() => closeLogTab("pi", WORKSPACE, logTabId(SCOPE)));
  await waitFor(() => expect(commands.enabled("editor.saveCopy")).toBe(true));
  act(() => void commands.handleKey(SAVE_COPY));
  await waitFor(() =>
    expect(bridge.sent("files.saveCopy").map((input) => input.path)).toEqual([FILE])
  );
});

const ROW = {
  path: FILE,
  toggle: FILE,
  label: "trace.ts",
  kind: "file" as const,
  depth: 0,
  open: false,
  git: null,
  dirty: false,
  agent: null,
  hand: false,
  deleted: false,
  listing: null,
};

const saveItem = async () => {
  await act(async () => void fireEvent.contextMenu(screen.getByTestId("explorer-tree")));
  const item = within(screen.getByTestId("explorer-menu")).getByTestId("menu-save-copy");
  const text = item.textContent ?? "";

  fireEvent.keyDown(item, { key: "Escape" });

  return text;
};

test("the Files menu hints ⇧⌘S on the open file's row only while that file is shown", async () => {
  mountApp(
    <Tree
      place={{ key: "pi:w-1", hostKey: "pi", workspaceId: WORKSPACE, root: "/home/sam/repo" }}
      rows={[ROW]}
      draft={null}
      focused={FILE}
      tabs={{ tabs: [], active: FILE }}
      hostLabel="Pi Lab"
      canManage={false}
      onOpen={() => undefined}
    />
  );

  expect(await saveItem()).toContain("⇧⌘S");

  act(() => showLogTab(SCOPE, "TypeScript", WORKSPACE));
  const hidden = await saveItem();

  expect(hidden).toContain("Save a copy to this Mac…");
  expect(hidden).not.toContain("⇧⌘S");
});
