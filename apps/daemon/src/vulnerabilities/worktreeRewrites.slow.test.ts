/** Which rewrites of a real Git Worktree's directories keep its book (ADR 0129, ENG-1806). */
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutOfBook, DomainEvent, SweepId } from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import { HEAVY_GIT_MS, makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { recordSample, seedCheckout, sweep } from "./checkoutIdentity.testing.ts";
import { Vulnerabilities } from "./service.ts";
import { FINDER, finish, HOME, layerAt, start } from "./service.testing.ts";
import { sessionShare } from "./sessionShare.ts";

interface Place {
  readonly root: string;
  readonly cwd: string;
  /** Git's administrative directory for the Worktree. */
  readonly admin: string;
}

const pointAt = (cwd: string, admin: string) =>
  writeFileSync(join(cwd, ".git"), `gitdir: ${admin}\n`);

const copyUnderAnotherName = ({ cwd, admin }: Place) => {
  cpSync(admin, `${admin}2`, { recursive: true });
  pointAt(cwd, `${admin}2`);
};

const rename = ({ cwd, admin }: Place) => {
  renameSync(admin, `${admin}-moved`);
  pointAt(cwd, `${admin}-moved`);
};

const replaceByCopy = ({ admin }: Place) => {
  cpSync(admin, `${admin}.new`, { recursive: true, preserveTimestamps: true });
  rmSync(admin, { recursive: true });
  renameSync(`${admin}.new`, admin);
};

/** `run` on a Worktree with one finished Sweep, `S-1`, that recorded `V-1`. */
const onSweptWorktree = async <A, E>(
  run: (place: Place) => Effect.Effect<A, E, Vulnerabilities | EventStore>
) => {
  const root = await makeRepo({ "src/example.txt": "Sample text\n" });
  const outside = tempDir("polaris-worktree-rewrites-");
  const cwd = join(outside, "feature");

  try {
    await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
    const head = await gitText(cwd, ["rev-parse", "HEAD"]);
    const admin = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);

    return await Effect.runPromise(
      Effect.gen(function* () {
        yield* seedCheckout(root, cwd, head);
        yield* sweep;

        return yield* run({ root, cwd, admin });
      }).pipe(Effect.provide(layerAt(join(outside, "state.sqlite"))))
    );
  } finally {
    removeTempDir(outside);
    removeTempDir(root);
  }
};

const bookAt = (cwd: string) => Vulnerabilities.use((s) => s.book(HOME, worktreeIdFor(cwd)));

const idsOf = (rows: ReadonlyMap<unknown, unknown>) => [...rows.keys()].map(String);

const earlier = Vulnerabilities.use((s) => s.earlierHere(FINDER, HOME));

const listedKey = Effect.map(
  Vulnerabilities.use((s) => s.books(HOME)),
  ({ books }) => books.find((b) => b.handle === "S-1")!.key
);

test.each([
  ["copied to another name", copyUnderAnotherName],
  ["renamed", rename],
  ["replaced by a copy under its name", replaceByCopy],
])(
  "a Worktree whose administrative directory is %s keeps its book",
  (_, rewrite) =>
    onSweptWorktree((place) =>
      Effect.gen(function* () {
        const { cwd } = place;
        const share = sessionShare(yield* bookAt(cwd), FINDER);
        const keyBefore = yield* listedKey;

        rewrite(place);
        // Git itself still works there: this is the same Worktree.
        const branch = yield* Effect.promise(() => gitText(cwd, ["branch", "--show-current"]));
        expect(branch).toBe("feature");

        const book = yield* bookAt(cwd);
        expect(idsOf(book.sweeps)).toEqual(["S-1"]);
        expect(idsOf(book.vulnerabilities)).toEqual(["V-1"]);
        expect(sessionShare(book, FINDER)).toBe(share);
        expect(yield* earlier).toEqual([]);

        // A Client still holds the key it listed before the rewrite.
        const picked = yield* Vulnerabilities.use((s) =>
          s.selected(HOME, checkoutOfBook(keyBefore))
        );

        expect(idsOf(picked.book.sweeps)).toEqual(["S-1"]);

        yield* start(FINDER);
        yield* recordSample();
        const next = yield* finish(FINDER);
        expect(idsOf(next.sweeps)).toEqual(["S-1", "S-2"]);
        expect(idsOf(next.vulnerabilities)).toEqual(["V-1"]);
      })
    ),
  HEAVY_GIT_MS
);

test(
  "a Worktree whose .git file names a missing directory keeps its book",
  () =>
    onSweptWorktree(({ cwd, admin }) =>
      Effect.gen(function* () {
        pointAt(cwd, `${admin}-gone`);
        expect(idsOf((yield* bookAt(cwd)).vulnerabilities)).toEqual(["V-1"]);
      })
    ),
  HEAVY_GIT_MS
);

const removeAndAdd = async ({ root, cwd }: Place) => {
  await gitText(root, ["worktree", "remove", "--force", cwd]);
  await gitText(root, ["worktree", "add", cwd, "feature"]);
};

/** Both directories made again with the files they had. */
const fromBackup = async ({ cwd, admin }: Place) => {
  for (const path of [cwd, admin]) {
    cpSync(path, `${path}.backup`, { recursive: true });
    rmSync(path, { recursive: true });
    mkdirSync(path);

    for (const entry of readdirSync(`${path}.backup`))
      cpSync(join(`${path}.backup`, entry), join(path, entry), { recursive: true });
  }
};

test.each([
  ["removed and added again", removeAndAdd],
  ["brought back from a backup", fromBackup],
])(
  "a Worktree %s starts a new book, and the session is told where the earlier one is",
  (_, replace) =>
    onSweptWorktree((place) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => replace(place));
        expect(idsOf((yield* bookAt(place.cwd)).sweeps)).toEqual([]);

        const before = [{ handle: SweepId.make("S-1"), sweeps: 1, open: 1 }];
        expect(yield* earlier).toEqual(before);

        yield* start(FINDER);
        yield* recordSample();
        expect(idsOf((yield* finish(FINDER)).vulnerabilities)).toEqual(["V-2"]);
        expect(yield* earlier).toEqual(before);
      })
    ),
  HEAVY_GIT_MS
);

test(
  "a Worktree Polaris saw removed starts a new book and names no earlier one",
  () =>
    onSweptWorktree((place) =>
      Effect.gen(function* () {
        const store = yield* EventStore;
        const worktreeId = worktreeIdFor(place.cwd);
        const worktree = (yield* store.model).worktrees.get(worktreeId)!;

        yield* Effect.promise(() => removeAndAdd(place));
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorktreeRemoved.make({ worktreeId, workspaceId: HOME }),
              DomainEvent.cases.WorktreeDetected.make({ worktree }),
            ]),
        });

        expect(idsOf((yield* bookAt(place.cwd)).sweeps)).toEqual([]);
        expect(yield* earlier).toEqual([]);
      })
    ),
  HEAVY_GIT_MS
);
