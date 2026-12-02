import { readFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";
import { libcPath } from "../platform/index.ts";

export interface ProcessIdentity {
  readonly parentPid: number;
  readonly started: string;
}

/** How the Daemon reads the process tree; tests pass a fake. */
export interface ProcessTable {
  readonly identity: (pid: number) => ProcessIdentity;
  readonly parentPid: (pid: number) => number;
}

/** Linux stat's comm can contain spaces and parentheses; fields follow its last closing paren. */
export const linuxProcessIdentity = (stat: string): ProcessIdentity => {
  const fields = stat
    .slice(stat.lastIndexOf(")") + 2)
    .trim()
    .split(/\s+/);

  const parentPid = Number(fields[1]);
  const started = fields[19];

  if (!Number.isInteger(parentPid) || parentPid < 0 || !started || !/^\d+$/.test(started))
    throw new Error("invalid /proc stat");

  return { parentPid, started };
};

const open = () =>
  dlopen(libcPath(), {
    proc_pidinfo: {
      args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
  });

let library: ReturnType<typeof open> | undefined;

const darwin = () => (library ??= open());

/**
 * The parent alone, which macOS also reports for other users' processes: SSH and
 * Terminal sessions run under root's `sshd-session` and `login`.
 */
export const parentPid = (pid: number): number => {
  if (process.platform === "linux")
    return linuxProcessIdentity(readFileSync(`/proc/${pid}/stat`, "utf8")).parentPid;

  if (process.platform !== "darwin") throw new Error("process identity unavailable");
  // PROC_PIDT_SHORTBSDINFO: proc_bsdshortinfo is 64 bytes, its parent PID at 4.
  const buffer = new Uint8Array(64);
  const size = darwin().symbols.proc_pidinfo(pid, 13, 0, buffer, buffer.byteLength);

  if (size !== buffer.byteLength) throw new Error(`cannot inspect process ${pid}`);

  return new DataView(buffer.buffer).getUint32(4, true);
};

/** Parent and start time; macOS answers only for this user's processes. */
export const processIdentity = (pid: number): ProcessIdentity => {
  if (process.platform === "linux")
    return linuxProcessIdentity(readFileSync(`/proc/${pid}/stat`, "utf8"));

  if (process.platform !== "darwin") throw new Error("process identity unavailable");
  // Darwin's proc_bsdinfo contains parent PID at 16 and start timeval at 120/128.
  const buffer = new Uint8Array(136);
  const size = darwin().symbols.proc_pidinfo(pid, 3, 0, buffer, buffer.byteLength);

  if (size !== buffer.byteLength) throw new Error(`cannot inspect process ${pid}`);
  const view = new DataView(buffer.buffer);

  return {
    parentPid: view.getUint32(16, true),
    started: `${view.getBigUint64(120, true)}:${view.getBigUint64(128, true)}`,
  };
};

export const liveProcessTable: ProcessTable = { identity: processIdentity, parentPid };
