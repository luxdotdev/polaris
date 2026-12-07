import { dlopen } from "bun:ffi";
import { libcPath } from "../../platform/index.ts";
import { processStatus } from "../processTable.ts";

// These syscall numbers are shared by the supported Linux targets (arm64 and x64).
const SYS_PIDFD_OPEN = 434n;

const SYS_PIDFD_SEND_SIGNAL = 424n;

interface PidFdTable {
  readonly open: (pid: number) => number;
  readonly started: (pid: number) => string | undefined;
  readonly send: (fd: number, signal: number) => number;
  readonly close: (fd: number) => void;
}

export const signalPinned = (table: PidFdTable, pid: number, started: string, signal: number) => {
  const fd = table.open(pid);

  if (fd < 0) return;

  try {
    if (table.started(pid) === started) table.send(fd, signal);
  } finally {
    table.close(fd);
  }
};

export const openPidFdTable = (): PidFdTable => {
  if (process.arch !== "arm64" && process.arch !== "x64")
    throw new Error("Unsupported Linux architecture for pidfd");

  const { symbols } = dlopen(libcPath(), {
    syscall: { args: ["i64", "i64", "i64", "i64", "i64"], returns: "i64" },
    close: { args: ["i32"], returns: "i32" },
  });

  const table: PidFdTable = {
    open: (pid) => Number(symbols.syscall(SYS_PIDFD_OPEN, BigInt(pid), 0n, 0n, 0n)),
    started: (pid) => processStatus(pid)?.started,
    send: (fd, signal) =>
      Number(symbols.syscall(SYS_PIDFD_SEND_SIGNAL, BigInt(fd), BigInt(signal), 0n, 0n)),
    close: (fd) => void symbols.close(fd),
  };

  const self = table.open(process.pid);

  if (self < 0) throw new Error("Dedicated ACP needs Linux pidfd support");

  try {
    if (table.send(self, 0) !== 0) throw new Error("Dedicated ACP cannot signal Linux pidfds");
  } finally {
    table.close(self);
  }

  return table;
};
