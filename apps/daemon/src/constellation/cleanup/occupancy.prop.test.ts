import { expect, spyOn } from "bun:test";
import { mkdirSync, promises, realpathSync, rmdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  AgentSession,
  Attempt,
  Constellation,
  ConstellationId,
  SessionId,
  TaskId,
} from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Struct } from "effect";
import { AT, draft, HOST, planned, task, WS } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { emptyModel, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { occupancyReads } from "./occupancy.ts";
import { pathResolver } from "./paths.ts";

const PATHS = 3;

const step = gen.record({
  op: gen.constantFrom("read", "read", "last read", "appear"),
  path: gen.int(0, PATHS - 1),
});

const truth = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

propTest(
  "a last read sees every path that appeared, and no path is looked up synchronously twice (V-7)",
  { maxRuns: 60, timeout: 60_000 },
  property(gen.array(step, { minLength: 4, maxLength: 24 }), async (steps) => {
    const dir = newTempDir("cleanup-paths-");
    const target = join(dir, "target");
    mkdirSync(target);
    const paths = Array.from({ length: PATHS }, (_, i) => join(dir, `path-${i}`));
    const appeared = new Set<string>();
    const looked = spyOn(realpathSync, "native");

    try {
      const { real, lookAgain } = pathResolver();

      for (const { op, path } of steps) {
        const chosen = paths[path]!;

        if (op === "appear" && !appeared.has(chosen)) {
          symlinkSync(target, chosen, "junction");
          appeared.add(chosen);
        } else if (op === "read") real(chosen);
        else if (op === "last read") {
          await lookAgain();
          expect(paths.map(real)).toEqual(paths.map(truth));
        }
      }

      for (const path of paths)
        expect(looked.mock.calls.filter(([p]) => p === path).length).toBeLessThanOrEqual(1);
    } finally {
      looked.mockRestore();
      removeTempDir(dir);
    }
  })
);

const record = (id: string, cwd: string): SessionRecord => ({
  session: new AgentSession({
    id: SessionId.make(id),
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd,
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  }),
  titleLocked: false,
  turns: [],
  pending: new Map(),
  subagents: new Map(),
});

const withSession = (model: ReadModel, id: string, cwd: string): ReadModel => ({
  ...model,
  sessions: new Map(model.sessions).set(SessionId.make(id), record(id, cwd)),
});

const A = TaskId.make("A");

const { graph } = planned([task(A)]);

/** With another Constellation whose live Attempt is in `worktree`, of a session not in the model. */
const withAttempt = (model: ReadModel, id: string, worktree: string): ReadModel => {
  const other = ConstellationId.make(id);
  const attempt = Attempt.make(Struct.assign(draft(A, id, SessionId.make(id)), { worktree }));

  return {
    ...model,
    constellations: new Map(model.constellations).set(other, {
      ...planned([task(A)]),
      graph: Constellation.make(Struct.assign(graph, { id: other, attempts: [attempt] })),
    }),
  };
};

/** The directories the missing paths are in; the last doesn't exist either. */
const PARENTS = ["trees", "links", "nowhere"];

const run = gen.record({
  /** What happens in each candidate between its first read and its last. */
  candidates: gen.array(gen.constantFrom("nothing", "session", "attempt", "alias", "other"), {
    minLength: 1,
    maxLength: 8,
  }),
  missing: gen.array(gen.int(0, PARENTS.length - 1), { minLength: 0, maxLength: 24 }),
});

propTest(
  "K candidates and M missing paths take K + M lookups, and the last read misses nobody (V-7)",
  { maxRuns: 60, timeout: 60_000 },
  property(run, async ({ candidates, missing }) => {
    const dir = realpathSync.native(newTempDir("cleanup-reads-"));

    for (const name of ["trees", "links", "elsewhere"]) mkdirSync(join(dir, name));
    const trees = candidates.map((_, i) => join(dir, "trees", `candidate-${i}`));

    for (const tree of trees) mkdirSync(tree);

    // Each alias a candidate may get idles in a session from the start, as every missing path does.
    const alias = (i: number) => join(dir, "links", `alias-${i}`);
    const gone = missing.map((parent, i) => join(dir, PARENTS[parent]!, `gone-${i}`));
    const absent = [...gone, ...trees.map((_, i) => alias(i))];
    let model = absent.reduce((m, cwd, i) => withSession(m, `idle-${i}`, cwd), emptyModel);

    const looked = spyOn(realpathSync, "native");
    const lookedAgain = spyOn(promises, "realpath");
    const listed = spyOn(promises, "readdir");

    try {
      const { read, readLast } = occupancyReads({
        model: Effect.sync(() => model),
        storage: { assignedSessions: () => [], assignmentsForSession: () => Effect.succeed([]) },
        hostId: HOST,
        graph,
      });

      let appeared = 0;

      for (const [i, event] of candidates.entries()) {
        const tree = trees[i]!;
        expect((await Effect.runPromise(read)).occupied(tree)).toBeNull();

        if (event === "session") model = withSession(model, `new-${i}`, tree);
        else if (event === "attempt") model = withAttempt(model, `attempt-${i}`, tree);
        else if (event === "alias" || event === "other") {
          symlinkSync(event === "alias" ? tree : join(dir, "elsewhere"), alias(i), "junction");
          appeared++;
        }

        const user = (await Effect.runPromise(readLast)).occupied(tree);
        expect(user !== null).toBe(["session", "attempt", "alias"].includes(event));

        // Removed, which changes the directory the other candidates and missing paths are in.
        if (user === null) rmdirSync(tree);
      }

      expect(looked.mock.calls.length).toBeLessThanOrEqual(trees.length + absent.length);
      expect(lookedAgain.mock.calls.length).toBe(appeared);
      expect(listed.mock.calls.length).toBeLessThanOrEqual(trees.length * PARENTS.length);
    } finally {
      looked.mockRestore();
      lookedAgain.mockRestore();
      listed.mockRestore();
      removeTempDir(dir);
    }
  })
);
