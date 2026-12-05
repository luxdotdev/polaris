/**
 * Reading an import from the Host (ENG-1087): every file is a regular one under
 * `IMPORT_LIMITS.bytes`, opened without following a symlink at its name. An agent's files are
 * opened descriptor by descriptor beneath one of its roots, so no symlink is followed below it.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, read } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Effect, Schema } from "effect";
import { IMPORT_LIMITS, importRefused } from "./report.ts";

/** Windows has no `O_NOFOLLOW` (nor `O_NONBLOCK`): there `openAnywhere` checks the name itself. */
const OPEN: Partial<typeof constants> = constants;

const NO_FOLLOW = OPEN.O_NOFOLLOW;

const FLAGS = constants.O_RDONLY | (NO_FOLLOW ?? 0) | (OPEN.O_NONBLOCK ?? 0);

const WINDOWS = process.platform === "win32";

const MiB = 1024 * 1024;

/** Symlinks followed while anchoring a root, as the system's own (macOS's `/var`). */
const MAX_HOPS = 32;

/** Why a read failed, as the refusal says it. */
class Unreadable extends Error {}

const inside = (root: string, path: string) => {
  const rest = relative(root, path);

  return rest === "" || (!rest.startsWith("..") && !isAbsolute(rest));
};

/** A root as given and as reached: the path its files are opened beneath. */
interface Anchor {
  readonly given: string;
  readonly real: string;
}

const partsOf = (path: string) => path.split(sep).filter(Boolean);

/**
 * `root` reached component by component, following only symlinks the superuser owns (the
 * system's); null when a symlink of anyone else's leads there, so no one can redirect it.
 */
const anchorOf = async (root: string): Promise<Anchor | null> => {
  const pending = partsOf(resolve(root));
  let real: string = sep;
  let hops = 0;

  for (let part = pending.shift(); part !== undefined; part = pending.shift()) {
    const next = join(real, part);
    const entry = await lstat(next).catch(() => null);

    if (entry === null) return null;

    if (entry.isSymbolicLink()) {
      hops += 1;

      if (entry.uid !== 0 || hops > MAX_HOPS) return null;
      pending.unshift(...partsOf(resolve(real, await readlink(next))));
      real = sep;
    } else if (entry.isDirectory()) real = next;
    else return null;
  }

  return { given: resolve(root), real };
};

/** Where `path` lies under one of `anchors`, as a real root and the path beneath it. */
const placeOf = (anchors: ReadonlyArray<Anchor>, path: string) => {
  for (const anchor of anchors)
    for (const base of [anchor.given, anchor.real])
      if (inside(base, path))
        return { root: anchor.real, path: join(anchor.real, relative(base, path)) };

  return null;
};

/** An opened file and how to let it go. */
interface Opened {
  readonly fd: number;
  readonly close: () => void;
}

/** How a file is opened: the user's at any path, an agent's beneath its anchors. */
type Opener = (path: string) => Opened;

/** Refuses a symlink at the name, and a file swapped for another between the check and the open. */
export const openChecked = (path: string) => {
  const named = lstatSync(path);

  if (named.isSymbolicLink()) throw new Unreadable(`${basename(path)} is a symlink`);
  const fd = openSync(path, FLAGS);
  const opened = fstatSync(fd);

  if (opened.ino !== named.ino || opened.dev !== named.dev) {
    closeSync(fd);
    throw new Unreadable(`${basename(path)} changed while it was read`);
  }

  return fd;
};

const openAnywhere: Opener = (path) => {
  const fd = NO_FOLLOW === undefined ? openChecked(path) : openSync(path, FLAGS);

  return { fd, close: () => closeSync(fd) };
};

/** Agent imports need `openat` beneath a held root, which Windows Hosts lack (ENG-1118). */
export const AGENT_ON_WINDOWS =
  "an agent can't import on a Windows host yet; the user can import it from the Desktop App";

const OUTSIDE = "is outside this session's workspace and the Codex Security scans";

/** `openat` beneath a held directory; loaded on an agent's first import, not at startup. */
type OpenPinned = typeof import("../../languages/media/native.ts").openPinned;

const openBeneath =
  (anchors: ReadonlyArray<Anchor>, openPinned: OpenPinned): Opener =>
  (path) => {
    const place = placeOf(anchors, path);

    if (place === null) throw new Unreadable(`${basename(path)} ${OUTSIDE}`);
    const { fd, close } = openPinned(place.root, place.path);

    return { fd, close };
  };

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
  let opened: Opened;

  try {
    opened = open(path);
  } catch (error) {
    if (error instanceof Unreadable) throw error;
    const why = await whyNot(path);

    if (why !== null) throw new Unreadable(why);

    if (optional) return null;
    throw new Unreadable(`${basename(path)} doesn't exist`);
  }

  try {
    return await contents(path, opened.fd);
  } finally {
    opened.close();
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

/** How `roots` are read beneath: an agent's anchored roots, or anywhere for the user. */
const openerFor = async (roots: ReadonlyArray<string> | null, absolute: string) => {
  if (roots === null) return openAnywhere;

  if (WINDOWS) throw new Unreadable(AGENT_ON_WINDOWS);
  const anchors = (await Promise.all(roots.map(anchorOf))).flatMap((a) => a ?? []);

  if (placeOf(anchors, absolute) === null) throw new Unreadable(`it ${OUTSIDE}`);

  const { openPinned } = await import("../../languages/media/native.ts");

  return openBeneath(anchors, openPinned);
};

/** The import's files and the sha256 of all they hold, or why nothing is imported. */
export const readImport = ({ path, base, roots }: ImportPath) =>
  Effect.tryPromise({
    try: async () => {
      const absolute = resolve(base, path);
      const files = await readFiles(absolute, await openerFor(roots, absolute));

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
