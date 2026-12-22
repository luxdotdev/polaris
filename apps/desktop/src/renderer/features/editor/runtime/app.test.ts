import "../../../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { createFakeFiles } from "../files/fake.ts";
import { fileKey, memoryKeyValue } from "../model/drafts.ts";
import { stopEditor } from "./actions.ts";
import { ensureEditor } from "./app.ts";
import { configureEditor, ensureBuffer, resetBuffers, viewOf, whenLoaded } from "./buffers.ts";

const stop = () => {
  globalThis.dispatchEvent(new Event("pagehide"));
  stopEditor();
  resetBuffers();
  configureEditor(null);
};

beforeEach(stop);

afterEach(() => {
  stop();
  standInBridge(null);
});

/** Opens `path` and types into it, so it has unsaved edits. */
const edit = async (path: string) => {
  const key = fileKey("local", path);

  ensureBuffer({
    file: { hostKey: "local", workspaceId: "ws", path },
    root: "/w",
    line: null,
    column: null,
    onEdit: () => undefined,
    onDirectory: () => undefined,
  });
  await whenLoaded(key);
  viewOf(key)?.dispatch({ changes: { from: 0, insert: "typed " } });
};

test("main hears of unsaved files until the page goes, then nothing from that Editor", async () => {
  const bridge = installFakeBridge();
  const files = createFakeFiles({ local: { "/w/a.ts": "a", "/w/b.ts": "b" } });

  ensureEditor({ app: () => initialState, files, kv: memoryKeyValue(), canWrite: () => true });
  await edit("/w/a.ts");

  expect(bridge.sent("editor.publishDirty").at(-1)).toEqual({
    files: [{ hostKey: "local", path: "/w/a.ts", unkept: false }],
  });

  globalThis.dispatchEvent(new Event("pagehide"));
  const before = bridge.sent("editor.publishDirty").length;

  await edit("/w/b.ts");

  expect(bridge.sent("editor.publishDirty")).toHaveLength(before);
});
