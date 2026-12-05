import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { LanguageTrustScope, LanguageError } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { TrustRecord, trustScopeKey, type TrustRepository } from "./index.ts";
import { readJson } from "../discovery/files.ts";

/** Where a Daemon keeps its Trust records under its private directory `root`. */
export const trustDirectory = (root: string) => join(root, "language-trust");

/** `decided`: a record names the root. `unreadable`: a record can't be read, so one might. */
export type ClaimOutcome = "claimed" | "decided" | "unreadable";

/** A file repository that can also grant Trust to a directory nobody has decided on yet. */
export interface FileTrustRepository extends TrustRepository {
  /**
   * Writes `record` (revision 1) only when every record reads and none, under any scope, names
   * its canonical root. Runs in the same queue as `compareAndSet`.
   */
  claimUndecidedRoot(record: TrustRecord): Promise<ClaimOutcome>;
}

const shared = new Map<string, FileTrustRepository>();

/** The one repository for `directory` in this process, so every Trust write shares one queue. */
export const sharedFileTrustRepository = (directory: string): FileTrustRepository => {
  const found = shared.get(directory);

  if (found !== undefined) return found;
  const created = createFileTrustRepository(directory);

  shared.set(directory, created);

  return created;
};

/** One repository instance per Daemon, in its private Host state directory. No implicit home. */
export function createFileTrustRepository(directory: string): FileTrustRepository {
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;

  const file = (scope: typeof LanguageTrustScope.Type) =>
    join(directory, `${createHash("sha256").update(trustScopeKey(scope)).digest("hex")}.json`);

  async function read(scope: typeof LanguageTrustScope.Type) {
    try {
      return Schema.decodeUnknownSync(TrustRecord)(await readJson(file(scope)));
    } catch (error) {
      if (Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))(error)) return null;
      throw error;
    }
  }

  async function write(record: TrustRecord, expectedRevision: number) {
    const current = await read(record.trust.scope);

    if ((current?.trust.revision ?? 0) !== expectedRevision) return false;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const destination = file(record.trust.scope);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);

    try {
      try {
        await handle.writeFile(JSON.stringify(record));
        await handle.sync();
      } finally {
        await handle.close();
      }

      await rename(temporary, destination);
      const parent = await open(directory, "r");

      try {
        // Windows refuses fsync on a directory handle (EPERM); NTFS journals the rename itself.
        if (process.platform !== "win32") await parent.sync();
      } finally {
        await parent.close();
      }
    } finally {
      await unlink(temporary).catch(() => undefined);
    }

    return true;
  }

  /** Every record's canonical root, or null when one can't be read: it may hold a decision. */
  async function roots() {
    const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });

    const decoded = await Promise.all(
      files
        .filter((file) => file.endsWith(".json"))
        .map((file) =>
          readJson(join(directory, file)).then(
            (json) => Schema.decodeUnknownOption(TrustRecord)(json),
            () => Option.none<TrustRecord>()
          )
        )
    );

    if (!decoded.every(Option.isSome)) return null;

    return new Set(decoded.map((record) => record.value.canonicalRoot));
  }

  async function claim(record: TrustRecord): Promise<ClaimOutcome> {
    const known = await roots();

    if (known === null) return "unreadable";

    if (known.has(record.canonicalRoot)) return "decided";

    return (await write(record, 0)) ? "claimed" : "decided";
  }

  function compareAndSet(record: TrustRecord, expectedRevision: number) {
    return queued(() => write(Schema.decodeUnknownSync(TrustRecord)(record), expectedRevision));
  }

  function claimUndecidedRoot(record: TrustRecord) {
    return queued(() => claim(Schema.decodeUnknownSync(TrustRecord)(record)));
  }

  function queued<A>(run: () => Promise<A>): Promise<A> {
    if (pending >= 32)
      return Promise.reject(
        new LanguageError({
          reason: "queue-full",
          message: "Trust write queue is full",
          retryable: true,
        })
      );
    pending++;

    const operation = tail.then(run).finally(() => {
      pending--;
    });

    tail = operation.catch(() => undefined);

    return operation;
  }

  return { read, compareAndSet, claimUndecidedRoot };
}
