import { dlopen } from "bun:ffi";
import { libcPathOf } from "../detect.ts";
import { processStatus } from "../processTable.ts";

const PROC_UID_ONLY = 4;

const PROC_PIDUNIQIDENTIFIERINFO = 17;

const open = () =>
  dlopen(libcPathOf({ os: "darwin", arch: process.arch, libc: "none" }), {
    proc_listpids: { args: ["u32", "u32", "ptr", "i32"], returns: "i32" },
    proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
    responsibility_get_uniqueid_responsible_for_pid: { args: ["i32"], returns: "u64" },
  });

let library: ReturnType<typeof open> | undefined;

const darwin = () => (library ??= open()).symbols;

export const processUniqueId = (pid: number): bigint => {
  // proc_uniqidentifierinfo starts with a 16-byte UUID followed by p_uniqueid.
  const info = new BigUint64Array(7);
  const size = darwin().proc_pidinfo(pid, PROC_PIDUNIQIDENTIFIERINFO, 0n, info, info.byteLength);
  const id = info[2];

  if (size !== info.byteLength || !id)
    throw new Error("Could not identify the owned macOS process");

  return id;
};

export const ownDarwinResponsibility = (): bigint => {
  const id = processUniqueId(process.pid);

  if (darwin().responsibility_get_uniqueid_responsible_for_pid(process.pid) !== id)
    throw new Error("The macOS process supervisor does not own its responsibility identity");

  return id;
};

const userPids = (uid: number) => {
  const list = darwin().proc_listpids;
  const size = list(PROC_UID_ONLY, uid, null, 0);

  if (size <= 0) throw new Error("Could not size the macOS process list");

  for (let capacity = Math.ceil(size / 4) + 64; capacity <= 1_048_576; capacity *= 2) {
    const pids = new Int32Array(capacity);
    const bytes = list(PROC_UID_ONLY, uid, pids, pids.byteLength);

    if (bytes <= 0) break;

    if (bytes < pids.byteLength) return pids.subarray(0, Math.floor(bytes / 4));
  }

  throw new Error("Could not read the macOS process list");
};

/** Responsibility is inherited across fork, exec and reparenting, including for Apple binaries. */
export const ownedProcesses = (owner: bigint): ReadonlyArray<readonly [number, string]> => {
  const uid = process.getuid?.();

  if (uid === undefined) throw new Error("Could not identify the Daemon's user");
  const responsible = darwin().responsibility_get_uniqueid_responsible_for_pid;
  const owned: Array<readonly [number, string]> = [];

  for (const pid of userPids(uid)) {
    if (pid <= 1 || pid === process.pid || responsible(pid) !== owner) continue;
    const status = processStatus(pid);

    if (status !== undefined && !status.dead && responsible(pid) === owner)
      owned.push([pid, status.started]);
  }

  return owned;
};
