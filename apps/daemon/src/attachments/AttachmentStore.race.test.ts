import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AttachmentId, SessionId, WorkspaceId } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { removeTempDir, tempDir } from "../git/testing.ts";
import { AttachmentStore, ServiceError } from "../services.ts";
import { AttachmentMaintenance, AttachmentStoreLive } from "./AttachmentStore.ts";

const cleanup: Array<string> = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

const archived = WorkspaceId.make("ws-archived");

const kept = WorkspaceId.make("ws-kept");

const s1 = SessionId.make("ses_1");

const bytes = (text: string) => new TextEncoder().encode(text);

const run = <A, E>(effect: Effect.Effect<A, E, AttachmentStore | AttachmentMaintenance>) => {
  const home = tempDir("polaris-attach-race-");
  cleanup.push(home);

  return Effect.runPromise(
    Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          yield* (yield* AttachmentMaintenance).setSettings({
            default: { kind: "on-archive" },
            workspaces: { [kept]: { kind: "never" } },
          });

          return yield* effect;
        }),
        AttachmentStoreLive({
          root: join(home, "staging"),
          settingsPath: join(home, "attachment-settings.json"),
        })
      )
    )
  );
};

const stage = (
  workspaceId: WorkspaceId,
  content: Uint8Array | Stream.Stream<Uint8Array, ServiceError>
) =>
  Effect.gen(function* () {
    const store = yield* AttachmentStore;

    return yield* store.stage({
      sessionId: s1,
      workspaceId,
      name: "doc.txt",
      mimeType: "text/plain",
      bytes: content,
    });
  });

const archive = (sessionId: SessionId) =>
  Effect.gen(function* () {
    yield* (yield* AttachmentStore).onSessionArchived(sessionId);
  });

const clearAll = Effect.gen(function* () {
  yield* (yield* AttachmentMaintenance).clearNow();
});

/** A stage whose upload holds after its directory exists until `release` completes. */
const heldStage = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();

  const upload = Stream.fromEffect(
    Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.as(bytes("held"))
    )
  );

  const fiber = yield* Effect.forkChild(stage(kept, upload));
  yield* Deferred.await(started);

  return { fiber, release: Deferred.succeed(release, undefined) };
});

test.each([
  ["archiving its session", archive(s1)],
  ["clearing everything", clearAll],
] as const)("a stage in flight survives %s (ENG-1466)", async (_, cleanupNow) => {
  const staged = await run(
    Effect.gen(function* () {
      const { fiber, release } = yield* heldStage;
      yield* cleanupNow;
      yield* release;

      return yield* Fiber.join(fiber);
    })
  );

  expect(readFileSync(staged.hostPath, "utf8")).toBe("held");
});

test("two clears of the same Workspace at once both succeed (ENG-1466)", async () => {
  const results = await run(
    Effect.gen(function* () {
      for (let i = 0; i < 20; i++) yield* stage(archived, bytes(`file ${i}`));
      const maintenance = yield* AttachmentMaintenance;
      const clear = Effect.result(maintenance.clearNow({ workspaceId: archived }));

      return yield* Effect.all([clear, clear, clear], { concurrency: "unbounded" });
    })
  );

  expect(results.map((r) => r._tag)).toEqual(["Success", "Success", "Success"]);
});

test("archiving reads the folder the old naming gave the session, and only its own attachments (ENG-1467)", async () => {
  // Before ENG-1467 "a:b" and "a_b" shared the folder "a_b".
  const home = tempDir("polaris-attach-legacy-");
  cleanup.push(home);
  const root = join(home, "staging");

  const legacy = (sessionId: string) => {
    const id = AttachmentId.make(crypto.randomUUID());
    const dir = join(root, "a_b", id);
    mkdirSync(dir, { recursive: true });
    const hostPath = join(dir, "doc.txt");
    writeFileSync(hostPath, "legacy");
    writeFileSync(
      join(dir, ".meta.json"),
      JSON.stringify({
        id,
        name: "doc.txt",
        mimeType: "text/plain",
        size: 6,
        hostPath,
        sessionId,
        workspaceId: archived,
        stagedAt: Date.now(),
      })
    );

    return hostPath;
  };

  const colon = legacy("a:b");
  const underscore = legacy("a_b");

  await Effect.runPromise(
    Effect.scoped(
      Effect.provide(
        archive(SessionId.make("a:b")),
        AttachmentStoreLive({ root, settingsPath: join(home, "attachment-settings.json") })
      )
    )
  );

  expect([existsSync(colon), existsSync(underscore)]).toEqual([false, true]);
});
