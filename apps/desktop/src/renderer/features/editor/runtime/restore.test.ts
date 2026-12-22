import "../../../test/dom.testing.ts";
import { afterEach, expect, jest, test } from "bun:test";
import { openFile } from "../api.ts";
import { createFakeFiles } from "../files/fake.ts";
import { fileKey, memoryKeyValue, readTabs, workspaceKey, writeTabs } from "../model/drafts.ts";
import { emptyTabs, openTab } from "../model/tabs.ts";
import { loadTab, startEditor, stopEditor } from "./actions.ts";
import { resetBuffers, configureEditor, viewOf, whenLoaded } from "./buffers.ts";
import { editorStore } from "./store.ts";

// The Editor this test starts would otherwise serve the next test file's EditorPane.
afterEach(() => {
  jest.useRealTimers();
  stopEditor();
  resetBuffers();
  configureEditor(null);
});

test("the first queued outside tab persists and loads again after editor startup", async () => {
  const path = "/tmp/report.txt";
  const kv = memoryKeyValue();
  const files = createFakeFiles({ local: { [path]: "Report on disk" } });

  const config = {
    files,
    kv,
    prefs: () => ({ vim: false, autosave: false }),
    canWrite: () => true,
    hostLabel: () => "This Mac",
    hostHome: () => null,
  };

  jest.useFakeTimers();
  openFile({ hostKey: "local", workspaceId: "repo", path });
  startEditor(config);
  await whenLoaded(fileKey("local", path));
  // Tabs are written once they have been still for 300 ms.
  jest.advanceTimersByTime(300);
  expect(readTabs(kv)[workspaceKey("local", "repo")]?.active).toBe(path);

  resetBuffers();
  editorStore.setState({ tabs: {} });
  startEditor(config);
  loadTab("local", "repo", path);
  await whenLoaded(fileKey("local", path));
  expect(editorStore.getState().tabs[workspaceKey("local", "repo")]?.active).toBe(path);
  expect(viewOf(fileKey("local", path))?.state.doc.toString()).toBe("Report on disk");
});

test("a stopped Editor's pending tab write is dropped, so the saved tabs stay as they were", () => {
  jest.useFakeTimers();
  const kv = memoryKeyValue();
  const saved = { [workspaceKey("local", "repo")]: openTab(emptyTabs, "/w/a.ts", false) };

  writeTabs(kv, saved);
  startEditor({
    files: createFakeFiles({ local: { "/w/a.ts": "a", "/w/b.ts": "b" } }),
    kv,
    prefs: () => ({ vim: false, autosave: false }),
    canWrite: () => true,
    hostLabel: () => "This Mac",
    hostHome: () => null,
  });
  const before = readTabs(kv);
  openFile({ hostKey: "local", workspaceId: "repo", path: "/w/b.ts" });
  stopEditor();
  jest.advanceTimersByTime(300);

  expect(before[workspaceKey("local", "repo")]?.active).toBe("/w/a.ts");
  expect(readTabs(kv)).toEqual(before);
});
