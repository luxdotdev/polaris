import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { collectUntilRetired, runOwnedCommand } from "./command.ts";

const neverOutputs = () => new Promise<string>(() => {});

const retirement = () => {
  const requested = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<boolean>();

  return {
    requested: requested.promise,
    confirm: complete.resolve,
    retire: () => {
      requested.resolve();

      return complete.promise;
    },
  };
};

const exercise = (
  cleanup: ReturnType<typeof retirement>,
  signal: AbortSignal,
  timeoutMs: number,
  collect: () => Promise<string>
) => collectUntilRetired(cleanup, { signal, timeoutMs }, collect, (reason) => reason);

const pending = (done: Promise<unknown>) =>
  Promise.race([done.then(() => false), Bun.sleep(5).then(() => true)]);

test.each([true, false])(
  "a successful CLI's output requires confirmed retirement (%s)",
  async (confirmed) => {
    const cleanup = retirement();

    const done = exercise(cleanup, new AbortController().signal, 1_000, () =>
      Promise.resolve("[]")
    );

    await cleanup.requested;
    expect(await pending(done)).toBe(true);
    cleanup.confirm(confirmed);
    expect(await done).toBe(confirmed ? "[]" : "could not retire");
  }
);

test("a CLI deadline retires the process even with pending output", async () => {
  const cleanup = retirement();
  const done = exercise(cleanup, new AbortController().signal, 0, neverOutputs);

  await cleanup.requested;
  expect(await pending(done)).toBe(true);
  cleanup.confirm(true);
  expect(await done).toBe("timed out");
});

test("interrupting a command waits for retirement before the Effect scope exits", async () => {
  const cleanup = retirement();
  const started = Promise.withResolvers<void>();

  const fiber = Effect.runFork(
    runOwnedCommand(
      (signal) => {
        started.resolve();

        return exercise(cleanup, signal, 1_000, neverOutputs);
      },
      () => "failed"
    )
  );

  await started.promise;
  const done = Effect.runPromise(Fiber.interrupt(fiber));

  await cleanup.requested;
  expect(await pending(done)).toBe(true);
  cleanup.confirm(true);
  await done;
});
