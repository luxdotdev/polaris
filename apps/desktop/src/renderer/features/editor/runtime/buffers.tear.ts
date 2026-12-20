/**
 * One open file against its disk under interleavings (05-7): edits, saves, agent writes, deletes
 * and restores, with the watch's reports arriving late, in order, between any of them.
 */
import "../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { FileVersion } from "../model/buffer.ts";
import { createFakeFiles, type FakeFiles } from "../files/fake.ts";
import { fileKey, memoryKeyValue } from "../model/drafts.ts";
import {
  configureEditor,
  ensureBuffer,
  keepMine,
  resetBuffers,
  saveBuffer,
  viewOf,
  whenLoaded,
} from "./buffers.ts";
import { editorStore, modelOf } from "./store.ts";

const HOST = "host";

const PATH = "/w/a.ts";

const KEY = fileKey(HOST, PATH);

const TEXTS = ["base", "theirs"] as const;

const DELETED = "This file was deleted on disk.";

interface App {
  readonly files: FakeFiles;
  /** Watch reports the Daemon sent that the editor hasn't heard yet, oldest first. */
  readonly reports: Array<() => void>;
  readonly saves: Set<Promise<boolean>>;
}

type Act =
  | { readonly op: "type" }
  | { readonly op: "save" }
  | { readonly op: "agent-write"; readonly text: (typeof TEXTS)[number] }
  | { readonly op: "remove" }
  | { readonly op: "deliver" }
  | { readonly op: "keep-mine" };

interface Snap {
  readonly reports: number;
  readonly exists: boolean;
  readonly disk: string | null;
  readonly text: string | null;
  readonly base: string | null;
  readonly dirty: boolean;
  readonly conflict: boolean;
  readonly error: string | null;
  readonly deleted: boolean;
}

/** Lets reads, writes, saves and the reloads they start run out, without delivering reports. */
const settle = async (app: App) => {
  for (let i = 0; i < 4; i++) {
    await Promise.all(app.saves);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const run = (app: App, a: Act) => {
  const view = viewOf(KEY);

  switch (a.op) {
    case "type":
      view?.dispatch({ changes: { from: view.state.doc.length, insert: "!" } });
      break;
    case "save": {
      const save = saveBuffer(KEY);
      app.saves.add(save);
      void save.finally(() => app.saves.delete(save));
      break;
    }

    case "agent-write":
      app.files.agentWrite(HOST, PATH, a.text);
      break;
    case "remove":
      app.files.remove(HOST, PATH);
      break;
    case "deliver":
      app.reports.shift()?.();
      break;
    case "keep-mine":
      keepMine(KEY);
      break;
  }
};

const buffer = host<App, Act, null, Snap>({
  async open() {
    resetBuffers();
    const files = createFakeFiles({ [HOST]: { [PATH]: "base" } });
    const app: App = { files, reports: [], saves: new Set() };

    configureEditor({
      files: {
        ...files,
        watch: (target, report) =>
          files.watch(target, (version: FileVersion | null) =>
            app.reports.push(() => report(version))
          ),
      },
      kv: memoryKeyValue(),
      prefs: () => ({ vim: false, autosave: false }),
      canWrite: () => true,
      hostLabel: () => "Fake Host",
      hostHome: () => null,
    });

    const opened = ensureBuffer({
      file: { hostKey: HOST, workspaceId: "ws", path: PATH },
      root: "/w",
      line: null,
      column: null,
      onEdit: () => undefined,
      onDirectory: () => undefined,
    });

    await whenLoaded(opened.key);

    return app;
  },
  async act(app, a) {
    run(app, a);
    await settle(app);

    return null;
  },
  observe(app) {
    const model = modelOf(KEY);
    const disk = app.files.text(HOST, PATH);

    return {
      reports: app.reports.length,
      exists: disk !== null,
      disk,
      text: viewOf(KEY)?.state.sliceDoc() ?? null,
      base: model?.base ?? null,
      dirty: model?.dirty ?? false,
      conflict: model?.conflict != null,
      error: model?.error ?? null,
      deleted: editorStore.getState().buffers[KEY]?.deleted ?? false,
    };
  },
  async close(app) {
    app.reports.length = 0;
    await settle(app);
    resetBuffers();
  },
});

export default test<Act, null, { buffer: typeof buffer }>({
  id: "editor-buffer-disk",
  maxSteps: 14,
  hosts: { buffer },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "type" }, 3),
      choice<Act>({ op: "save" }, 3),
      choice<Act>({ op: "remove" }),
      choice<Act>({ op: "keep-mine" }),
      // Not take-theirs: a conflict outlives the disk returning to base (model/buffer.ts onDisk).
      ...TEXTS.map((text) => choice<Act>({ op: "agent-write", text }, 2)),
    ];

    if (w.snapshots.buffer.reports > 0) out.push(choice<Act>({ op: "deliver" }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.buffer.send(a);
  },
  check(w) {
    const s = w.snapshots.buffer;

    expect(s.dirty || s.text === s.base, "a-clean-buffer-shows-its-base").toEqual(true);

    // Once every report is heard, the buffer agrees with the disk.
    if (s.reports > 0) return;
    expect(s.deleted, "deleted-follows-the-disk").toEqual(!s.exists);

    expect(s.exists && s.error === DELETED, "no-deleted-error-on-a-file-that-is-there").toEqual(
      false
    );

    if (s.exists && !s.dirty && !s.conflict)
      expect(s.text, "a-clean-buffer-follows-the-disk").toEqual(s.disk);
  },
});
