/**
 * Reading an import from the Host (ENG-1087): no symlink is followed, at the path or the scan
 * directory's files; every file is a regular one under `IMPORT_LIMITS.bytes`, pinned by inode
 * while it is read; and, for an agent, the path must lie under one of its roots.
 */
import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { Effect, Schema } from "effect";
import { IMPORT_LIMITS, importRefused } from "./report.ts";

const FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const MiB = 1024 * 1024;

/** Why a read failed, as the refusal says it. */
class Unreadable extends Error {}

const inside = (root: string, path: string) => {
  const rest = relative(root, path);

  return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
};

/** Whether `path`'s real directory lies under one of `roots`; any path when `roots` is null. */
const allowed = async (path: string, roots: ReadonlyArray<string> | null) => {
  if (roots === null) return true;
  const real = await realpath(path).catch(() => null);

  if (real === null) return false;
  const reals = await Promise.all(roots.map((root) => realpath(root).catch(() => null)));

  return reals.some((root) => root !== null && inside(root, real));
};

type Roots = ReadonlyArray<string> | null;

/** The opened file is the one at a real path under `roots`, whatever was swapped meanwhile. */
const confined = async (path: string, opened: { ino: number; dev: number }, roots: Roots) => {
  if (roots === null) return;
  const real = await realpath(path).catch(() => null);
  const there = real === null ? null : await stat(real).catch(() => null);

  if (
    real === null ||
    there === null ||
    there.ino !== opened.ino ||
    there.dev !== opened.dev ||
    !(await allowed(real, roots))
  )
    throw new Unreadable(`${basename(path)} is outside the places this session may import from`);
};

/** The file's bytes, or `Unreadable`; `null` when it doesn't exist and `optional`. */
const readBounded = async (
  path: string,
  optional: boolean,
  roots: Roots
): Promise<Uint8Array | null> => {
  const before = await lstat(path).catch(() => null);

  if (before === null) {
    if (optional) return null;
    throw new Unreadable(`${basename(path)} doesn't exist`);
  }

  if (before.isSymbolicLink()) throw new Unreadable(`${basename(path)} is a symlink`);

  if (!before.isFile()) throw new Unreadable(`${basename(path)} is not a regular file`);

  if (before.size > IMPORT_LIMITS.bytes)
    throw new Unreadable(
      `${basename(path)} is ${Math.ceil(before.size / MiB)} MiB; an import reads at most ${IMPORT_LIMITS.bytes / MiB} MiB`
    );

  const handle = await open(path, FLAGS);

  try {
    const opened = await handle.stat();

    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev)
      throw new Unreadable(`${basename(path)} changed while it was read`);
    await confined(path, opened, roots);
    const buffer = Buffer.alloc(IMPORT_LIMITS.bytes + 1);
    let length = 0;

    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);

      if (bytesRead === 0) break;
      length += bytesRead;
    }

    if (length > IMPORT_LIMITS.bytes)
      throw new Unreadable(`${basename(path)} grew past ${IMPORT_LIMITS.bytes / MiB} MiB`);

    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
};

/** One file of an import as read: its name, bytes and JSON. */
export interface ReadFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly json: Schema.Json;
}

const parsed = (name: string, bytes: Uint8Array): ReadFile => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    // SAFETY: JSON.parse answers JSON values only.
    return { name, bytes, json: JSON.parse(text) as Schema.Json };
  } catch {
    throw new Unreadable(`${name} is not JSON`);
  }
};

/** What was read: one SARIF file, or a Codex Security scan's documents. */
export type ImportFiles =
  | { readonly kind: "sarif"; readonly file: ReadFile }
  | {
      readonly kind: "codex-security";
      readonly findings: ReadFile;
      readonly coverage: ReadFile | null;
      readonly manifest: ReadFile | null;
    };

const optionalFile = async (dir: string, name: string, roots: Roots) => {
  const bytes = await readBounded(join(dir, name), true, roots);

  return bytes === null ? null : parsed(name, bytes);
};

const isCodexFindings = Schema.is(
  Schema.Struct({ documentType: Schema.Literal("codex-security.findings") })
);

/** A scan directory: its findings.json, else its exported SARIF. */
const readScanDirectory = async (dir: string, roots: Roots): Promise<ImportFiles> => {
  const findings = await optionalFile(dir, "findings.json", roots);

  if (findings === null) {
    const exports = join(dir, "exports");

    if ((await lstat(exports).catch(() => null))?.isSymbolicLink() === true)
      throw new Unreadable("exports is a symlink");
    const sarif = await optionalFile(exports, "results.sarif", roots);

    if (sarif === null)
      throw new Unreadable("the directory holds neither findings.json nor exports/results.sarif");

    return { kind: "sarif", file: sarif };
  }

  return {
    kind: "codex-security",
    findings,
    coverage: await optionalFile(dir, "coverage.json", roots),
    manifest: await optionalFile(dir, "scan-manifest.json", roots),
  };
};

const readFiles = async (path: string, roots: Roots): Promise<ImportFiles> => {
  const entry = await lstat(path).catch(() => null);

  if (entry === null) throw new Unreadable("nothing is there");

  if (entry.isSymbolicLink()) throw new Unreadable("it is a symlink");

  if (entry.isDirectory()) return readScanDirectory(path, roots);
  const file = parsed(basename(path), (await readBounded(path, false, roots)) ?? new Uint8Array());

  if (!isCodexFindings(file.json)) return { kind: "sarif", file };
  const dir = resolve(path, "..");

  return {
    kind: "codex-security",
    findings: file,
    coverage: await optionalFile(dir, "coverage.json", roots),
    manifest: await optionalFile(dir, "scan-manifest.json", roots),
  };
};

export interface ImportPath {
  /** As the caller gave it; a relative one is resolved against `base`. */
  readonly path: string;
  readonly base: string;
  /** Where an agent may import from; null for the user, who may import any path on the Host. */
  readonly roots: ReadonlyArray<string> | null;
}

/** The import's files and the sha256 of all they hold, or why nothing is imported. */
export const readImport = ({ path, base, roots }: ImportPath) =>
  Effect.tryPromise({
    try: async () => {
      const absolute = resolve(base, path);

      if (!(await allowed(absolute, roots)))
        throw new Unreadable("it is outside this session's workspace and the Codex Security scans");
      const files = await readFiles(absolute, roots);

      const read =
        files.kind === "sarif"
          ? [files.file]
          : [files.findings, files.coverage, files.manifest].flatMap((f) => f ?? []);

      const hasher = new Bun.CryptoHasher("sha256");

      for (const file of read) hasher.update(file.name).update("\u0000").update(file.bytes);

      return { files, digest: hasher.digest("hex"), absolute };
    },
    catch: (error) =>
      importRefused(
        `Can't import ${path}: ${error instanceof Unreadable ? error.message : "it couldn't be read"}`,
        "Name a .sarif or Codex Security findings.json file, or a Codex Security scan directory, that is a regular file under 32 MiB and not a symlink."
      ),
  });
