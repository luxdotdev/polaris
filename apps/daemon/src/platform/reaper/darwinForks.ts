import { dlopen } from "bun:ffi";
import { libcPath } from "../index.ts";

const open = () =>
  dlopen(libcPath(), {
    kqueue: { args: [], returns: "i32" },
    kevent64: { args: ["i32", "ptr", "i32", "ptr", "i32", "u32", "ptr"], returns: "i32" },
    fcntl: { args: ["i32", "i32", "i32"], returns: "i32" },
    close: { args: ["i32"], returns: "i32" },
  });

let library: ReturnType<typeof open> | undefined;

const KEVENT64_SIZE = 48;

const F_SETFD = 2;

const FD_CLOEXEC = 1;

const EVFILT_PROC = -5;

const EV_ADD_CLEAR = 0x21;

const NOTE_FORK = 0x4000_0000;

const NOTE_EXIT = 0x8000_0000;

/** Darwin reports a fork, not its child's PID. A tree walk follows a pending event. */
export const watchForks = () => {
  const k = (library ??= open()).symbols;
  const fd = k.kqueue();

  if (fd < 0) return undefined;

  if (k.fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) {
    k.close(fd);

    return undefined;
  }

  const register = new Uint8Array(KEVENT64_SIZE);
  const view = new DataView(register.buffer);
  view.setInt16(8, EVFILT_PROC, true);
  view.setUint16(10, EV_ADD_CLEAR, true);
  view.setUint32(12, NOTE_FORK + NOTE_EXIT, true);
  const capacity = 32;
  const events = new Uint8Array(capacity * KEVENT64_SIZE);
  const ready = new DataView(events.buffer);
  const nonblocking = new BigUint64Array(2);

  return {
    watch: (pid: number) => {
      view.setBigUint64(0, BigInt(pid), true);

      return k.kevent64(fd, register, 1, null, 0, 0, nonblocking) === 0;
    },
    poll: () => {
      const count = k.kevent64(fd, null, 0, events, capacity, 0, nonblocking);

      if (count === 0) return undefined;
      const forks = new Set<number>();

      for (let i = 0; i < count; i++) {
        const offset = i * KEVENT64_SIZE;

        if ((ready.getUint32(offset + 12, true) & NOTE_FORK) !== 0)
          forks.add(Number(ready.getBigUint64(offset, true)));
      }

      return { forks, complete: count > 0 && count < capacity };
    },
    close: () => void k.close(fd),
  };
};
