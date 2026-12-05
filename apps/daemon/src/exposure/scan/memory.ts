/**
 * A child process's resident memory, read without spawning anything: `proc_pid_rusage` on macOS
 * (through `bun:ffi`), `/proc/<pid>/status` on Linux, `K32GetProcessMemoryInfo` on Windows; null
 * anywhere else, or once it can't be read.
 */
import { readFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";

const RUSAGE_INFO_V2 = 2;

/** `struct rusage_info_v2` in 64-bit words: resident size at 8, `phys_footprint` at 9. */
const RUSAGE_WORDS = 20;

type Reader = (pid: number) => number | null;

const darwinReader = (): Reader => {
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  });

  const usage = new BigUint64Array(RUSAGE_WORDS);

  return (pid) => {
    if (lib.symbols.proc_pid_rusage(pid, RUSAGE_INFO_V2, usage) !== 0) return null;

    return Math.max(Number(usage[8] ?? 0n), Number(usage[9] ?? 0n));
  };
};

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/** `PROCESS_MEMORY_COUNTERS` on x64 in 64-bit words: `cb` in word 0, `WorkingSetSize` at 2. */
const COUNTER_WORDS = 9;

const windowsReader = (): Reader => {
  const lib = dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    K32GetProcessMemoryInfo: { args: ["u64", "ptr", "u32"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });

  const counters = new BigUint64Array(COUNTER_WORDS);

  return (pid) => {
    const handle = lib.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);

    if (handle === 0n) return null;

    try {
      counters.fill(0n);
      counters[0] = BigInt(counters.byteLength);

      if (!lib.symbols.K32GetProcessMemoryInfo(handle, counters, counters.byteLength)) return null;

      return Number(counters[2] ?? 0n);
    } finally {
      lib.symbols.CloseHandle(handle);
    }
  };
};

const linuxResident: Reader = (pid) => {
  try {
    const match = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"));

    return match === null ? null : Number(match[1]) * 1024;
  } catch {
    return null;
  }
};

const unreadable: Reader = () => null;

let reader: Reader | undefined;

const readerFor = (platform: NodeJS.Platform): Reader => {
  if (platform === "linux") return linuxResident;

  if (platform === "darwin") return darwinReader();

  if (platform === "win32") return windowsReader();

  return unreadable;
};

/**
 * Bytes resident for `pid` (on macOS, the larger of resident size and footprint; on Windows, the
 * working set), or null where it can't be read.
 */
export const residentBytes = (pid: number): number | null =>
  (reader ??= readerFor(process.platform))(pid);
