/**
 * Reading an import from the Host (ENG-1087): every file is a regular one under
 * `IMPORT_LIMITS.bytes`, opened without following a symlink at its name. An agent's files are
 * opened descriptor by descriptor beneath one of its held roots (`anchor.ts`).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, read } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { Effect, Schema } from "effect";
import { sameFile } from "../../files/sameFile.ts";
import type { Anchor } from "./anchor.ts";
import { IMPORT_LIMITS, importRefused } from "./report.ts";

/** Windows has no `O_NOFOLLOW` (nor `O_NONBLOCK`): there `openAnywhere` checks the name itself. */
const OPEN: Partial<typeof constants> = constants;

const NO_FOLLOW = OPEN.O_NOFOLLOW;

const FLAGS = constants.O_RDONLY | (NO_FOLLOW ?? 0) | (OPEN.O_NONBLOCK ?? 0);

const WINDOWS = process.platform === "win32";

const MiB = 1024 * 1024;

/** Why a read failed, as the refusal says it. */
class Unreadable extends Error {}

const inside = (root: string, path: string) => {
  const rest = relative(root, path);

  return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
};

/** Where `path` lies under one of `anchors`: that anchor and the path beneath it. */
const placeOf = (anchors: ReadonlyArray<Anchor>, path: string) => {
  for (const anchor of anchors)
    for (const base of [anchor.given, anchor.real])
      if (inside(base, path)) return { anchor, path: relative(base, path) };

  return null;
};

/** How a file is opened, for its descriptor: the user's at any path, an agent's beneath its anchors. */
type Opener = (path: string) => number;

/** Refuses a symlink at the name, and a file swapped for another between the check and the open. */
export const openChecked = (path: string) => {
  const named = lstatSync(path, { bigint: true });

  if (named.isSymbolicLink()) throw new Unreadable(`${basename(path)} is a symlink`);
  const fd = openSync(path, FLAGS);

  if (!sameFile(fstatSync(fd, { bigint: true }), named)) {
    closeSync(fd);
    throw new Unreadable(`${basename(path)} changed while it was read`);
  }

  return fd;
};

const openAnywhere: Opener = (path) =>
  NO_FOLLOW === undefined ? openChecked(path) : openSync(path, FLAGS);

/** Agent imports need `openat` beneath a held root, which Windows Hosts lack (ENG-1118). */
export const AGENT_ON_WINDOWS =
  "an agent can't import on a Windows host yet; the user can import it from the Desktop App";

const OUTSIDE = "is outside this session's workspace and the Codex Security scans";

/** Why `path` couldn't be opened; null when nothing is there. */
const whyNot = async (path: string) => {
  const entry = await lstat(path).catch(() => null);
  const name = basename(path);

  if (entry === null) return null;

  if (entry.isSymbolicLink()) return `${name} is a symlink`;

  if (!entry.isFile()) return `${name} is not a regular file`;

  return `${name} couldn't be opened without following a symlink on its way`;
};

const chunk = (fd: number, buffer: Buffer, offset: number) =>
  new Promise<number>((accept, reject) => {
    read(fd, buffer, offset, buffer.length - offset, offset, (error, bytesRead) => {
      if (error === null) accept(bytesRead);
      else reject(error);
    });
  });

/** The opened file's bytes, at most the limit. */
const contents = async (path: string, fd: number) => {
  const opened = fstatSync(fd);

  if (!opened.isFile()) throw new Unreadable(`${basename(path)} is not a regular file`);

  if (opened.size > IMPORT_LIMITS.bytes)
    throw new Unreadable(
      `${basename(path)} is ${Math.ceil(opened.size / MiB)} MiB; an import reads at most ${IMPORT_LIMITS.bytes / MiB} MiB`
    );

  const buffer = Buffer.alloc(Math.min(opened.size, IMPORT_LIMITS.bytes) + 1);
  let length = 0;

  for (let n = await chunk(fd, buffer, 0); n > 0; n = await chunk(fd, buffer, length)) {
    length += n;

    if (length === buffer.length) break;
  }

  if (length > IMPORT_LIMITS.bytes || length > opened.size)
    throw new Unreadable(`${basename(path)} changed while it was read`);

  return buffer.subarray(0, length);
};

/** The file's bytes, or `Unreadable`; `null` when it doesn't exist and `optional`. */
const readBounded = async (path: string, optional: boolean, open: Opener) => {
  let fd: number;

  try {
    fd = open(path);
  } catch (error) {
    if (error instanceof Unreadable) throw error;
    const why = await whyNot(path);

    if (why !== null) throw new Unreadable(why);

    if (optional) return null;
    throw new Unreadable(`${basename(path)} doesn't exist`);
  }

  try {
    return await contents(path, fd);
  } finally {
    closeSync(fd);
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

const optionalFile = async (dir: string, name: string, open: Opener) => {
  const bytes = await readBounded(join(dir, name), true, open);

  return bytes === null ? null : parsed(name, bytes);
};

const isCodexFindings = Schema.is(
  Schema.Struct({ documentType: Schema.Literal("codex-security.findings") })
);

/** A scan directory: its findings.json, else its exported SARIF. */
const readScanDirectory = async (dir: string, open: Opener): Promise<ImportFiles> => {
  const findings = await optionalFile(dir, "findings.json", open);

  if (findings === null) {
    const exports = join(dir, "exports");

    if ((await lstat(exports).catch(() => null))?.isSymbolicLink() === true)
      throw new Unreadable("exports is a symlink");
    const sarif = await optionalFile(exports, "results.sarif", open);

    if (sarif === null)
      throw new Unreadable("the directory holds neither findings.json nor exports/results.sarif");

    return { kind: "sarif", file: sarif };
  }

  return {
    kind: "codex-security",
    findings,
    coverage: await optionalFile(dir, "coverage.json", open),
    manifest: await optionalFile(dir, "scan-manifest.json", open),
  };
};

const readFiles = async (path: string, open: Opener): Promise<ImportFiles> => {
  const entry = await lstat(path).catch(() => null);

  if (entry === null) throw new Unreadable("nothing is there");

  if (entry.isSymbolicLink()) throw new Unreadable("it is a symlink");

  if (entry.isDirectory()) return readScanDirectory(path, open);
  const file = parsed(basename(path), (await readBounded(path, false, open)) ?? new Uint8Array());

  if (!isCodexFindings(file.json)) return { kind: "sarif", file };
  const dir = resolve(path, "..");

  return {
    kind: "codex-security",
    findings: file,
    coverage: await optionalFile(dir, "coverage.json", open),
    manifest: await optionalFile(dir, "scan-manifest.json", open),
  };
};

export interface ImportPath {
  /** As the caller gave it; a relative one is resolved against `base`. */
  readonly path: string;
  readonly base: string;
  /** Where an agent may import from; null for the user, who may import any path on the Host. */
  readonly roots: ReadonlyArray<string> | null;
}

/** `use` with how files are opened: anywhere for the user, beneath an agent's roots, held meanwhile. */
const withOpener = async <A>(
  roots: ReadonlyArray<string> | null,
  absolute: string,
  use: (open: Opener) => Promise<A>
) => {
  if (roots === null) return use(openAnywhere);

  if (WINDOWS) throw new Unreadable(AGENT_ON_WINDOWS);
  // Loaded on an agent's first import, not at startup.
  const { anchorOf, openBeneath } = await import("./anchor.ts");
  const anchors: Array<Anchor> = [];

  try {
    for (const root of roots) {
      const anchor = anchorOf(root);

      if (anchor !== null) anchors.push(anchor);
    }

    if (placeOf(anchors, absolute) === null) throw new Unreadable(`it ${OUTSIDE}`);

    return await use((path) => {
      const place = placeOf(anchors, path);

      if (place === null) throw new Unreadable(`${basename(path)} ${OUTSIDE}`);
      const fd = openBeneath(place.anchor, place.path);

      if (fd === null) throw new Error("not opened");

      return fd;
    });
  } finally {
    for (const anchor of anchors) anchor.close();
  }
};

/** The import's files and the sha256 of all they hold, or why nothing is imported. */
export const readImport = ({ path, base, roots }: ImportPath) =>
  Effect.tryPromise({
    try: async () => {
      const absolute = resolve(base, path);
      const files = await withOpener(roots, absolute, (open) => readFiles(absolute, open));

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
