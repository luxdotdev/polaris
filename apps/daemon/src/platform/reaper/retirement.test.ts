import { expect, test } from "bun:test";
import { retireContainedJob } from "../windowsNative.ts";
import { collectUntilRetired } from "./command.ts";
import { posixSupervisorRetirement } from "./posixSupervisorRetirement.ts";
import { STOP_PROCESS } from "./messages.ts";
import { signalPinned } from "./pidfd.ts";

test("an unresponsive Linux supervisor does not keep the CLI waiting for retirement", async () => {
  const exit = Promise.withResolvers<number>();
  const watchdog = setTimeout(() => exit.resolve(1), 250);
  const messages: Array<unknown> = [];

  const retire = posixSupervisorRetirement(
    {
      exitCode: null,
      signalCode: null,
      exited: exit.promise,
      send: (message) => void messages.push(message),
      kill: () => {
        throw new Error("The supervisor must stay alive to retire adopted children");
      },
    },
    10
  );

  try {
    const result = await collectUntilRetired(
      { retire },
      { signal: new AbortController().signal, timeoutMs: 1_000 },
      async () => "[]",
      (reason) => reason
    );

    expect(result).toBe("could not retire");
    expect(await retire()).toBe(false);
    expect(messages).toEqual([STOP_PROCESS]);
  } finally {
    clearTimeout(watchdog);
    exit.resolve(0);
  }
});

test("Linux skips a process whose identity changed as it acquired the pidfd", () => {
  const openFds = new Set<number>();
  const signalled = new Set<number>();
  let currentStart = "old";

  const table = {
    open: () => {
      currentStart = "new";
      openFds.add(4);

      return 4;
    },
    started: () => currentStart,
    send: (fd: number) => {
      signalled.add(fd);

      return 0;
    },
    close: (fd: number) => void openFds.delete(fd),
  };

  signalPinned(table, 10, "old", 9);
  expect(signalled).toEqual(new Set());
  expect(openFds).toEqual(new Set());

  signalPinned(table, 10, "new", 9);
  expect(signalled).toEqual(new Set([4]));
  expect(openFds).toEqual(new Set());
});

test.each([
  { label: "already empty", requested: true, active: 0, confirmed: true },
  { label: "termination refused", requested: false, active: 1, confirmed: false },
  { label: "accounting unavailable", requested: true, active: undefined, confirmed: false },
  { label: "deadline with active members", requested: true, active: 1, confirmed: false },
])("Windows only confirms an empty Job ($label)", async ({ requested, active, confirmed }) => {
  let open = true;

  const result = await retireContainedJob(
    {
      terminate: () => requested,
      active: () => active,
      close: () => {
        open = false;
      },
    },
    () => Promise.resolve()
  );

  expect(open).toBe(false);
  expect(result).toBe(confirmed);
});
