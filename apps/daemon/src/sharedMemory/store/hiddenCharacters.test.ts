import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Lesson, SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import {
  type LessonMutation,
  type MemoryAgent,
  type MemoryWriteGuard,
  SharedMemory,
} from "../service.ts";
import { lessonStorePath } from "./database.ts";
import { sharedMemoryLayer } from "./index.ts";

const sessionId = SessionId.make("billing-agent");

const billing: MemoryAgent = {
  kind: "agent",
  context: {
    sessionId,
    workspaceId: WorkspaceId.make("billing"),
    sourceTurn: { sessionId, turnId: TurnId.make("first") },
  },
};

const user = { kind: "user" } as const;

const guard: MemoryWriteGuard = (write) => write(() => {});

const title = "Release steps";

const lesson = { title, body: "Use the checksum." };

const ref = ({ id, revision }: Lesson) => ({ id, expectedRevision: revision });

const applied = <A>(result: LessonMutation<A>): A => {
  if (result.kind !== "applied") throw new Error(`Expected applied, got ${result.kind}`);

  return result.value;
};

const run = <A, E>(root: string, effect: Effect.Effect<A, E, SharedMemory>) =>
  Effect.runPromise(Effect.provide(effect, sharedMemoryLayer(root)));

const fixture = async (use: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), "polaris-hidden-"));

  try {
    await use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const HIDE = "\u200B\u202E\u{E0061}";

test("V-61: an older lesson's hidden characters reach no reader, and its text can be saved again", () =>
  fixture(async (root) => {
    const [old, blank] = await run(
      root,
      Effect.gen(function* () {
        const store = yield* SharedMemory;

        return [
          applied(yield* store.create(billing, lesson, guard)),
          applied(yield* store.create(billing, { title: "Blank", body: "Blank" }, guard)),
        ] as const;
      })
    );

    const db = new Database(lessonStorePath(root));

    try {
      const write = db.query("UPDATE lessons SET title = ?, body = ? WHERE 'L-' || seq = ?");
      write.run(`Release${HIDE} steps`, `Use the ${HIDE}checksum.`, old.id);
      write.run(HIDE, HIDE, blank.id);
    } finally {
      db.close();
    }

    await run(
      root,
      Effect.gen(function* () {
        const store = yield* SharedMemory;
        const clean = { title, body: "Use the checksum." };
        const read = yield* store.read(billing, { id: old.id });
        expect(read).toMatchObject(clean);
        expect(yield* store.read(billing, { id: blank.id })).toMatchObject({
          title: "(only hidden characters)",
          body: "(only hidden characters)",
        });

        const { lessons } = yield* store.search(billing, {});
        expect(lessons.map((row) => row.title)).toContain(title);
        const { markdown } = yield* store.brief(billing);
        expect(markdown).toInclude(`## ${title}\n\nUse the checksum.`);
        expect(markdown).not.toMatch(/[\u200B\u202E\u{E0061}]/u);
        expect(applied(yield* store.revise(user, { ...ref(read), ...clean }, guard))).toMatchObject(
          clean
        );
      })
    );
  }));

test("V-61: the store saves no lesson with hidden characters, whoever calls it", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = yield* SharedMemory;
        const hidden = { title, body: `Use the ${HIDE}checksum.` };
        const saved = applied(yield* store.create(billing, lesson, guard));
        yield* Effect.flip(store.create(billing, hidden, guard));
        yield* Effect.flip(store.revise(user, { ...ref(saved), ...hidden }, guard));
        expect((yield* store.search(billing, {})).lessons).toEqual([
          expect.objectContaining({ id: saved.id, revision: saved.revision }),
        ]);
      })
    );
  }));
