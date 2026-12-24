import { afterEach, expect, test } from "bun:test";
import { existsSync, type PathLike } from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { type Attachment, SessionId, WorkspaceId } from "@polaris/protocol";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { removeTempDir, tempDir } from "../git/testing.ts";
import { AttachmentStore } from "../services.ts";
import { AttachmentMaintenance, AttachmentStoreLive } from "./AttachmentStore.ts";

// Pauses the store right where it has decided an owner folder is empty: after a readdir of it
// comes back empty, or before an rmdir of it runs.
let paused: { owner: string; whilePaused: () => Promise<void> } | null = null;

const takePause = (path: PathLike) => {
  if (paused === null || String(path) !== paused.owner) return null;
  const { whilePaused } = paused;
  paused = null;

  return whilePaused;
};

/** Every directory the store has asked for, settled or not. */
const made: Array<Promise<unknown>> = [];

const directories = {
  mkdir: (...args: Parameters<typeof fs.mkdir>) => {
    const making = fs.mkdir(...args);
    made.push(making);

    return making;
  },
  readdir: async (...args: Parameters<typeof fs.readdir>) => {
    const entries = await fs.readdir(...args);
    const whilePaused = entries.length === 0 ? takePause(args[0]) : null;

    if (whilePaused !== null) await whilePaused();

    return entries;
  },
  rmdir: async (...args: Parameters<typeof fs.rmdir>) => {
    const whilePaused = takePause(args[0]);

    if (whilePaused !== null) await whilePaused();

    return fs.rmdir(...args);
  },
};

const cleanup: Array<string> = [];

afterEach(() => {
  paused = null;
  made.length = 0;

  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

const s1 = SessionId.make("ses_1");

const stageInput = (workspaceId: string) => ({
  sessionId: s1,
  workspaceId: WorkspaceId.make(workspaceId),
  name: "doc.txt",
  mimeType: "text/plain",
  bytes: new TextEncoder().encode(workspaceId),
});

test("a stage into a folder survives the removal of that folder's last attachment (ENG-1466)", async () => {
  const home = tempDir("polaris-attach-prune-");
  cleanup.push(home);
  const root = join(home, "staging");
  const scope = Effect.runSync(Scope.make());

  try {
    const context = await Effect.runPromise(
      Layer.buildWithScope(
        AttachmentStoreLive({
          root,
          settingsPath: join(home, "attachment-settings.json"),
          // SAFETY: the store calls these with the arguments the wrappers pass through.
          directories: directories as never,
        }),
        scope
      )
    );

    const store = Context.get(context, AttachmentStore);
    const maintenance = Context.get(context, AttachmentMaintenance);
    await Effect.runPromise(store.stage(stageInput("ws-old")));

    let staged: Promise<Attachment> | undefined;

    paused = {
      owner: join(root, s1),
      whilePaused: async () => {
        staged = Effect.runPromise(store.stage(stageInput("ws-new")));
        // A stage that ignores the removal makes its folder in this turn: let that finish first.
        await new Promise((turn) => setImmediate(turn));
        await Promise.all(made);
      },
    };

    await Effect.runPromise(maintenance.clearNow({ workspaceId: WorkspaceId.make("ws-old") }));
    expect(staged, "the removal paused on the empty folder").toBeInstanceOf(Promise);

    expect(existsSync((await staged!).hostPath)).toBe(true);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});
