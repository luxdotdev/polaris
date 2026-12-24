/**
 * One indexing pass: find the Harness logs, and read only what was appended
 * to each since the last pass (by byte offset). A file that shrank or was
 * replaced (new inode) is read again from the start; dedup keeps that safe.
 */
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { Option } from "effect";
import { indexAntigravityFile } from "./antigravity.ts";
import {
  CLAUDE_SCAN,
  type ClaudeEntry,
  claudeRoots,
  parseClaudeLine,
  pathSession,
  recordClaudeEntry,
} from "./claude.ts";
import {
  type CodexState,
  decodeCodexState,
  encodeCodexState,
  indexCodexFile,
  newCodexState,
} from "./codex.ts";
import { FX_SESSION_ID, indexFxFile } from "./fx.ts";
import { discoverMuseLogs, indexMuseFile, MUSE_INVENTORY_BATCH } from "./muse.ts";
import { indexOpenCode } from "./opencode.ts";
import { scanLines, writeInSlices, yieldToLoop } from "./scan.ts";
import type { UsageWriter } from "./writer.ts";

export const HARNESSES = ["claude", "codex", "fx", "antigravity", "opencode", "muse"] as const;

export type UsageHarness = (typeof HARNESSES)[number];

export type Env = Readonly<Record<string, string | undefined>>;

type SourcePath = { readonly path: string; readonly root: string };

type LogSource = SourcePath &
  (
    | { readonly harness: "claude" | "codex" }
    | { readonly harness: "fx" | "antigravity" | "muse"; readonly native: string }
  );

export type LogFile = LogSource | (SourcePath & { readonly harness: "opencode" });

const jsonlUnder = (root: string): Array<string> => {
  if (!existsSync(root)) return [];

  try {
    return readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => join(root, name));
  } catch {
    return [];
  }
};

const home = (env: Env) => env.HOME || homedir();

const codexHome = (env: Env) => env.CODEX_HOME || join(home(env), ".codex");

const fxRoot = (env: Env) => join(env.FX_HOME || join(home(env), ".fx"), "sessions", "v2");

const antigravityRoot = (env: Env) => join(home(env), ".gemini", "antigravity-cli", "brain");

const openCodeRoot = (env: Env) =>
  env.OPENCODE_DB
    ? dirname(env.OPENCODE_DB)
    : join(env.XDG_DATA_HOME || join(home(env), ".local", "share"), "opencode");

const museRoot = (env: Env) =>
  join(env.XDG_DATA_HOME || join(home(env), ".local", "share"), "muse", "sessions");

export const usageRoots = (env: Env): ReadonlyArray<readonly [UsageHarness, string]> => [
  ...claudeRoots(env, home(env)).map((root) => ["claude", root] as const),
  ["codex", join(codexHome(env), "sessions")],
  ["codex", join(codexHome(env), "archived_sessions")],
  ["fx", fxRoot(env)],
  ["antigravity", antigravityRoot(env)],
  ["opencode", openCodeRoot(env)],
  ["muse", museRoot(env)],
];

const children = (root: string) => {
  try {
    return readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
};

const transcripts = (root: string, harness: "fx" | "antigravity", name: string, valid: RegExp) =>
  children(root).flatMap((entry): Array<LogFile> => {
    if (!entry.isDirectory() || !valid.test(entry.name)) return [];
    const path = join(root, entry.name, name);

    return existsSync(path) ? [{ harness, path, root, native: entry.name }] : [];
  });

const openCodeDatabases = (env: Env) => {
  const root = openCodeRoot(env);

  const paths = env.OPENCODE_DB
    ? [env.OPENCODE_DB]
    : children(root)
        .filter((entry) => /^opencode(?:-.+)?\.db$/.test(entry.name))
        .map((entry) => join(root, entry.name));

  return paths.map((path): LogFile => ({ harness: "opencode", path, root }));
};

const codexRollouts = (env: Env): Array<LogSource> => {
  const sessions = join(codexHome(env), "sessions");
  const archived = join(codexHome(env), "archived_sessions");
  const active = jsonlUnder(sessions);
  const activeRelative = new Set(active.map((path) => relative(sessions, path)));

  const files: Array<LogSource> = active.map((path) => ({
    harness: "codex",
    path,
    root: sessions,
  }));

  // The same rollout in both: the active copy wins.
  for (const path of jsonlUnder(archived))
    if (!activeRelative.has(relative(archived, path)))
      files.push({ harness: "codex", path, root: archived });

  return files;
};

/** Every usage source, in ccusage's order (by path). */
export const discoverLogs = async (
  env: Env,
  harnesses: ReadonlyArray<UsageHarness>
): Promise<Array<LogFile>> => {
  const files: Array<LogFile> = [];

  if (harnesses.includes("claude")) {
    for (const root of claudeRoots(env, home(env)))
      for (const path of jsonlUnder(root)) files.push({ harness: "claude", path, root });
  }

  if (harnesses.includes("codex")) files.push(...codexRollouts(env));

  if (harnesses.includes("fx"))
    files.push(...transcripts(fxRoot(env), "fx", "log.jsonl", FX_SESSION_ID));

  if (harnesses.includes("antigravity"))
    files.push(
      ...transcripts(
        antigravityRoot(env),
        "antigravity",
        ".system_generated/logs/transcript.jsonl",
        /^[^.]/
      )
    );

  if (harnesses.includes("opencode")) files.push(...openCodeDatabases(env));

  if (harnesses.includes("muse")) {
    const root = museRoot(env);

    for await (const path of discoverMuseLogs(root))
      files.push({ harness: "muse", root, path, native: basename(dirname(path)) });
  }

  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

const indexClaudeFile = async (
  writer: UsageWriter,
  file: LogFile,
  offset: number,
  size: number
) => {
  const session = pathSession(file.root, file.path);
  const entries: Array<ClaudeEntry> = [];

  const scanned = await scanLines(file.path, offset, size, CLAUDE_SCAN, (line) => {
    entries.push(...parseClaudeLine(line, session));

    return false;
  });

  await writeInSlices(entries, writer.transaction, (entry) => recordClaudeEntry(writer, entry));

  return scanned.offset;
};

const codexState = async (file: LogFile, state: string | null): Promise<CodexState> => {
  const saved = state === null ? Option.none() : decodeCodexState(state);

  return Option.isSome(saved)
    ? saved.value
    : newCodexState(file.path, relative(file.root, file.path).replace(/\.jsonl$/, ""));
};

const scanFile = async (
  writer: UsageWriter,
  file: LogSource,
  size: number,
  record: ReturnType<UsageWriter["file"]>
) => {
  const from = record?.offset ?? 0;

  switch (file.harness) {
    case "claude":
      return { offset: await indexClaudeFile(writer, file, from, size), state: null };
    case "antigravity":
      return {
        offset: await indexAntigravityFile(writer, file.path, file.native, from, size),
        state: null,
      };
    case "muse": {
      const offset = await indexMuseFile(writer, file.path, file.native, from, size);

      return offset === null ? null : { offset, state: null };
    }

    case "fx":
      return indexFxFile(writer, file, from, size, record?.state ?? null);
    case "codex": {
      if (record === null) writer.dropStream(file.path);
      const state = await codexState(file, record?.state ?? null);
      const offset = await indexCodexFile(writer, file.path, from, size, state);

      return { offset, state: encodeCodexState(state) };
    }
  }
};

/** An inode as the index keeps it: the digits of a signed 64-bit integer, exact past 2^53. */
const fileId = (ino: bigint) => BigInt.asIntN(64, ino).toString();

/** Brings one source up to date. Returns how many log bytes it read. */
export const indexFile = async (writer: UsageWriter, file: LogFile): Promise<number> => {
  let stat;

  try {
    stat =
      file.harness === "muse"
        ? lstatSync(file.path, { bigint: true })
        : statSync(file.path, { bigint: true });
  } catch {
    return 0;
  }

  if (!stat.isFile()) return 0;
  const { path, harness } = file;
  const size = Number(stat.size);
  const ino = fileId(stat.ino);
  const saved = writer.file(path);

  const record =
    saved?.harness === harness && saved.ino === ino && size >= saved.offset ? saved : null;

  if (harness === "opencode") {
    await indexOpenCode(writer, {
      path,
      harness,
      ino,
      size,
      offset: 0,
      state: record?.state ?? null,
    });

    return 0;
  }

  if (record?.size === size) return 0;
  const progress = await scanFile(writer, file, size, record);

  if (progress === null) return 0;
  writer.putFile({ path, harness, size, ino, ...progress });

  return size - (record?.offset ?? 0);
};

/** Default garbage cadence: a first build of gigabytes of logs then peaks near 150 MiB. */
export const GC_EVERY_BYTES = 64 * 1024 * 1024;

/** Brings every file up to date, collecting garbage every `gcEveryBytes` read (Pi 4 memory). */
export const indexLogs = async (
  writer: UsageWriter,
  files: ReadonlyArray<LogFile>,
  gcEveryBytes = GC_EVERY_BYTES,
  /** Called after each file, e.g. to report progress. */
  afterFile: () => void = () => {}
): Promise<number> => {
  let total = 0;
  let sinceGc = 0;
  let museFiles = 0;

  for (const file of files) {
    const read = await indexFile(writer, file);
    total += read;
    sinceGc += read;

    if (sinceGc >= gcEveryBytes) {
      Bun.gc(true);
      sinceGc = 0;
    }

    afterFile();

    if (file.harness === "muse" && ++museFiles % MUSE_INVENTORY_BATCH === 0) await yieldToLoop();
  }

  return total;
};
