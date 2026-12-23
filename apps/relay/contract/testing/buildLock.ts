/**
 * A lock across processes around cargo's build, so parallel test files can't race rustup's
 * first-time toolchain install (ENG-995). The OS holds it and frees it when its owner dies.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** SQLite's longest busy timeout, about 24 days: a waiter waits as long as the build takes. */
const FOREVER_MS = 2 ** 31 - 1;

/** Runs `work` while this process holds the lock at `path`, waiting for any other holder. */
export const withBuildLock = <A>(path: string, work: () => A): A => {
  mkdirSync(dirname(path), { recursive: true });
  const lock = new Database(path);

  try {
    lock.run(`PRAGMA busy_timeout = ${FOREVER_MS}`);
    lock.run("BEGIN EXCLUSIVE");

    return work();
  } finally {
    lock.close();
  }
};
