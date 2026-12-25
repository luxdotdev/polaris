/**
 * Holds a Workspace still while Muse Code opens a session in it: Muse reads `.mcp.json` as it
 * answers `session/new`, `session/resume` or `session/load`, after Polaris has checked for one.
 * A change ends the open and stops Muse; it can't undo what Muse already ran (ADR 0155).
 */
import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { type Context, Deferred, Effect } from "effect";
import { nativeWatchesLive } from "../../files/fsevents.ts";
import { subscribeDirectoryChanges } from "../../files/watch.ts";
import { HarnessError } from "../HarnessDriver.ts";
import { guardMuseWorkspace, PROJECT_MCP_FILE } from "./museMcp.ts";
import { confirmMuseWorkspace, requireMuseWorkspace } from "./museTrust.ts";

/** Lets a change made just before Muse answered reach its watch: the system's time, not a Clock's. */
const settle = Effect.promise(() => Bun.sleep(100));

/** Folders that ignore case report a name as it was written, and fold it as Unicode does. */
const anyCase = new RegExp(`^${PROJECT_MCP_FILE.replaceAll(".", "\\.")}$`, "iu");

const isProjectMcp = (name: string) => anyCase.test(name);

const changed = () =>
  new HarnessError({
    harness: "muse",
    message:
      "This folder changed while Muse Code was starting, so Polaris stopped it. Check for a .mcp.json, then try again.",
  });

const unwatchable = () =>
  new HarnessError({
    harness: "muse",
    message:
      "Could not watch this workspace for .mcp.json while starting. Muse Code did not start.",
  });

/** The folder and its ancestors, along the path given and the real one. */
const foldersTo = (cwd: string, canonical: string) => {
  const folders = new Set<string>();

  for (const base of [resolve(cwd), canonical])
    for (let dir = base; ; dir = dirname(dir)) {
      folders.add(dir);

      if (dir === dirname(dir)) break;
    }

  return folders;
};

/** Which folders the path goes through: a swapped folder or symlink reads differently. */
const identityOf = async (cwd: string, dirs: Iterable<string>) => {
  const ids = [await realpath(cwd)];

  for (const dir of dirs) {
    const { dev, ino } = await lstat(dir, { bigint: true });
    ids.push(`${dev}:${ino}`);
  }

  return ids.join("\n");
};

/** Only the Host user's own processes are held off, and they can't add to a folder they can't write. */
const writable = (dir: string) =>
  access(dir, constants.W_OK).then(
    function allowed() {
      return true;
    },
    function refused() {
      return false;
    }
  );

/**
 * Runs `open` with the folder's canonical path. It fails, and `open` is interrupted, when a
 * `.mcp.json` appears in the folder or an ancestor, or the path starts leading elsewhere.
 */
export const openInMuseWorkspace = <A, E, R>(
  cwd: string,
  open: (canonical: string) => Effect.Effect<A, E, R>
) =>
  Effect.contextWith((opener: Context.Context<R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const canonical = yield* requireMuseWorkspace(cwd);
        const folders = foldersTo(cwd, canonical);
        const identity = Effect.tryPromise({ try: () => identityOf(cwd, folders), catch: changed });
        const before = yield* identity;
        const moved = yield* Deferred.make<never, HarnessError>();
        const runFork = Effect.runForkWith(yield* Effect.context<never>());

        const confirm = Effect.flatMap(identity, (now) =>
          now === before ? Effect.void : Effect.fail(changed())
        );

        const onChange = (path: string) => {
          if (isProjectMcp(basename(path))) Deferred.doneUnsafe(moved, Effect.fail(changed()));
          // A folder on the path also reports changes that leave it in place.
          else if (folders.has(path))
            runFork(Effect.catch(confirm, (e) => Deferred.fail(moved, e)));
        };

        for (const dir of folders)
          if (yield* Effect.promise(() => writable(dir)))
            yield* Effect.acquireRelease(
              Effect.try({
                try: () => subscribeDirectoryChanges(dir, onChange),
                catch: unwatchable,
              }),
              (stop) => Effect.sync(stop)
            );

        yield* Effect.promise(nativeWatchesLive);

        // Again, now that nothing can change unseen.
        yield* confirmMuseWorkspace(cwd, canonical);

        const guarded = Effect.gen(function* () {
          // The agent outlives the watches, so it keeps its opener's scope.
          const opened = yield* Effect.provideContext(open(canonical), opener);
          yield* settle;
          yield* confirm;
          yield* Effect.mapError(guardMuseWorkspace(cwd), changed);

          return opened;
        });

        return yield* Effect.raceFirst(guarded, Deferred.await(moved));
      })
    )
  );
