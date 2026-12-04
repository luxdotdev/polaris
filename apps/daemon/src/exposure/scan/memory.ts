/**
 * A child process's resident memory, read without spawning anything: `proc_pid_rusage` on macOS
 * (through `bun:ffi`), `/proc/<pid>/status` on Linux; null anywhere else, or once it has exited.
 */
import { readFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";

const RUSAGE_INFO_V2 = 2;

/** `struct rusage_info_v2` in 64-bit words: resident size at 8, `phys_footprint` at 9. */
const RUSAGE_WORDS = 20;

const darwinReader = () => {
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  });

  const usage = new BigUint64Array(RUSAGE_WORDS);

  return (pid: number) => {
    if (lib.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V2, usage) !== 0) return null;

    return Math.max(Number(usage[8] ?? 0n), Number(usage[9] ?? 0n));
  };
};

const linuxResident = (pid: number) => {
  try {
    const match = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"));

    return match === null ? null : Number(match[1]) * 1024;
  } catch {
    return null;
  }
};

let darwin: ((pid: number) => number | null) | undefined;

/** Bytes resident for `pid` (on macOS, the larger of resident size and footprint), or null. */
export const residentBytes = (pid: number): number | null => {
  if (process.platform === "linux") return linuxResident(pid);

  if (process.platform !== "darwin") return null;
  darwin ??= darwinReader();

  return darwin(pid);
};
