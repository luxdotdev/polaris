/** A downloaded Update is checked before Squirrel sees it (docs/adr/0116). */
import { mkdir, readdir, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { childProcesses } from "@polaris/client/process/node";
import { hashesOf } from "./download.ts";
import type { OfferedUpdate } from "./release.ts";
import { unzip } from "./unzip.ts";

export interface Ran {
  readonly code: number | null;
  readonly stdout: string;
}

/** Runs a tool to its end; aborting `stop` kills it. */
export type Run = (file: string, args: ReadonlyArray<string>, stop?: AbortSignal) => Promise<Ran>;

/** Checking a full app takes seconds; a tool silent for two minutes is stuck. */
const TOOL_TIMEOUT_MS = 120_000;

/** An unpacked Update may take this much disk; Polaris is a few hundred megabytes. */
export const MAX_UNPACKED_BYTES = 2 * 1024 ** 3;

/** The real tools, as child processes. */
export const runTool: Run = (file, args, stop) =>
  new Promise((resolve) => {
    const child = childProcesses.spawn({ file, args, timeoutMs: TOOL_TIMEOUT_MS });
    let stdout = "";

    stop?.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });

    if (stop?.aborted === true) child.kill("SIGKILL");

    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      stdout += text;
    });
    child.stderr?.resume();
    child.once("error", () => resolve({ code: null, stdout }));
    child.once("close", (code) => resolve({ code, stdout }));
  });

/** The running app's designated requirement: the same test Squirrel.Mac applies to an Update. */
export const designatedRequirement = async (bundle: string, exec: Run = runTool) => {
  const shown = await exec("/usr/bin/codesign", ["--display", "--requirements", "-", bundle]);
  const requirement = /^(?:# )?designated => (.+)$/m.exec(shown.stdout)?.[1]?.trim();

  return shown.code === 0 && requirement !== undefined && requirement !== "" ? requirement : null;
};

/** Any write to the file moves its change time, which no program can set back. */
const stateOf = async (file: FileHandle) => {
  const { size, mtimeNs, ctimeNs } = await file.stat({ bigint: true });

  return `${size} ${mtimeNs} ${ctimeNs}`;
};

export interface MacVerifyInput {
  /** The downloaded zip as opened: it is unpacked from this descriptor, never by its path. */
  readonly file: FileHandle;
  /** A scratch folder beside the download; removed whatever the outcome. */
  readonly scratch: string;
  /** The running Polaris.app, whose signer the Update must share. */
  readonly bundle: string;
  readonly run?: Run;
  /** Stops the unpacking and the signature check. */
  readonly signal?: AbortSignal;
  /** Replaces `MAX_UNPACKED_BYTES`; tests only. */
  readonly maxUnpackedBytes?: number;
}

/** The zip holds one app whose signature is intact and satisfies the running app's requirement. */
export const verifyMacUpdate = async (input: MacVerifyInput): Promise<boolean> => {
  const exec = input.run ?? runTool;
  const signal = input.signal ?? new AbortController().signal;

  try {
    const before = await stateOf(input.file);
    const requirement = await designatedRequirement(input.bundle, exec);

    if (requirement === null) return false;
    await exec("/bin/rm", ["-rf", input.scratch]);
    await mkdir(input.scratch, { recursive: true });
    await unzip({
      file: input.file,
      into: input.scratch,
      limit: input.maxUnpackedBytes ?? MAX_UNPACKED_BYTES,
      signal,
    });

    const apps = (await readdir(input.scratch)).filter((entry) => entry.endsWith(".app"));

    if (apps.length !== 1) return false;

    const app = join(input.scratch, apps[0] ?? "");

    const checked = await exec(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", `-R=${requirement}`, app],
      signal
    );

    // Written to meanwhile, what was checked may not be what would be served.
    return checked.code === 0 && (await stateOf(input.file)) === before;
  } catch {
    return false;
  } finally {
    // A child process: the unpacked app is large, and Electron's own fs cannot empty its asar.
    await exec("/bin/rm", ["-rf", input.scratch]).catch(() => undefined);
  }
};

/** Windows: the size and hashes the feed promised over https, read from the open file. */
export const verifyWindowsUpdate = async (
  _path: string,
  update: OfferedUpdate,
  bytes: number,
  file: FileHandle
) => {
  if (update.sha1 === null || update.bytes !== bytes) return false;

  try {
    if ((await file.stat()).size !== bytes) return false;
    const hashes = await hashesOf(file);

    return (
      hashes.sha1 === update.sha1 && (update.sha256 === null || hashes.sha256 === update.sha256)
    );
  } catch {
    return false;
  }
};
