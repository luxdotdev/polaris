import { readdirSync, readFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";
import { libcPathOf } from "./detect.ts";

export interface ProcessIdentity {
  readonly parentPid: number;
  readonly started: string;
}

export interface ProcessStatus extends ProcessIdentity {
  readonly group: number;
  readonly dead: boolean;
}

/** How the Daemon reads the process tree; tests pass a fake. */
export interface ProcessTable {
  readonly identity: (pid: number) => ProcessIdentity;
  readonly parentPid: (pid: number) => number;
}

/** Linux stat's comm can contain spaces and parentheses; fields follow its last closing paren. */
const linuxProcessStatus = (stat: string): ProcessStatus => {
  const fields = stat
    .slice(stat.lastIndexOf(")") + 2)
    .trim()
    .split(/\s+/);

  const parentPid = Number(fields[1]);
  const started = fields[19];

  if (!Number.isInteger(parentPid) || parentPid < 0 || !started || !/^\d+$/.test(started))
    throw new Error("invalid /proc stat");

  return { parentPid, started, group: Number(fields[2]), dead: /^[ZX]$/.test(fields[0]!) };
};

export const linuxProcessIdentity = (stat: string): ProcessIdentity => {
  const { parentPid, started } = linuxProcessStatus(stat);

  return { parentPid, started };
};

const open = () =>
  dlopen(libcPathOf({ os: "darwin", arch: process.arch, libc: "none" }), {
    proc_pidinfo: {
      args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
    proc_listchildpids: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32],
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
const readStatus = (pid: number): ProcessStatus => {
  if (process.platform === "linux")
    return linuxProcessStatus(readFileSync(`/proc/${pid}/stat`, "utf8"));

  if (process.platform !== "darwin") throw new Error("process identity unavailable");
  // Darwin's proc_bsdinfo has ppid at 16, pgid at 100 and start timeval at 120/128.
  const buffer = new Uint8Array(136);
  const size = darwin().symbols.proc_pidinfo(pid, 3, 0, buffer, buffer.byteLength);

  if (size !== buffer.byteLength) throw new Error(`cannot inspect process ${pid}`);
  const view = new DataView(buffer.buffer);

  return {
    parentPid: view.getUint32(16, true),
    started: `${view.getBigUint64(120, true)}:${view.getBigUint64(128, true)}`,
    group: view.getUint32(100, true),
    dead: view.getUint32(4, true) === 5, // SZOMB
  };
};

export const processIdentity = (pid: number): ProcessIdentity => {
  const { parentPid, started } = readStatus(pid);

  return { parentPid, started };
};

export const processStatus = (pid: number): ProcessStatus | undefined => {
  try {
    return readStatus(pid);
  } catch {
    return undefined;
  }
};

const linuxChildren = (pid: number): Array<number> => {
  const children: Array<number> = [];
  const task = `/proc/${pid}/task`;

  for (const tid of readdirSync(task)) {
    try {
      const pids = readFileSync(`${task}/${tid}/children`, "utf8").trim();

      if (pids !== "") children.push(...pids.split(/\s+/).map(Number));
    } catch {
      // The thread may exit during the walk.
    }
  }

  return children;
};

/** Uses the same native process tree sources as the bench sampler. */
export const processChildren = (pid: number): ReadonlyArray<number> => {
  try {
    if (process.platform === "linux") return linuxChildren(pid);

    if (process.platform === "darwin") {
      const list = darwin().symbols.proc_listchildpids;
      const estimate = list(pid, null, 0);
      const pids = new Int32Array(Math.max(32, estimate * 2));
      const count = list(pid, pids, pids.byteLength);

      return [...pids.subarray(0, Math.max(0, count))];
    }
  } catch {
    // The parent may exit during the walk.
  }

  return [];
};

export const liveProcessTable: ProcessTable = { identity: processIdentity, parentPid };
