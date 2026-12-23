import { Effect, Schedule } from "effect";

const LIMIT_MS = 2000;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export async function reported(ready: () => boolean, find: () => string | null) {
  for (let i = 0; i < 50 && !ready(); i++) await Bun.sleep(10);

  for (let i = 0; i < 100; i++) {
    if (ready()) return;
    await Bun.sleep(20);
  }

  const deadline = Date.now() + LIMIT_MS;

  while (!ready() && Date.now() < deadline) await tick();

  while (!ready()) {
    if (performance.now() > deadline) throw new Error("timed out");
    await tick();
  }

  let tries = 0;

  do {
    tries += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
  } while (find() === null && tries < 10);

  for (;;) {
    if (find() !== null || tries++ > 20) break;
    await tick();
  }

  for (const wait of [10, 20, 40]) {
    if (ready()) break;
    await Bun.sleep(wait);
  }

  await Effect.runPromise(
    Effect.fail("no").pipe(Effect.retry({ times: 200, schedule: Schedule.spaced(10) }))
  );
}

export async function silent(
  ready: () => boolean,
  write: (offset: number) => number,
  cases: ReadonlyArray<() => void>
) {
  while (!ready()) await tick();

  for (;;) {
    if (ready()) break;
    await tick();
  }

  // The counter is only read, or names each turn: the poll still ends on its condition.
  for (let i = 0; !ready(); i++) {
    write(i);
    await tick();
  }

  // A plain repeat waits for nothing.
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));

  // Progress, not a count of tries.
  let offset = 0;

  while (offset < 100) {
    try {
      offset += write(offset);
    } catch (error) {
      if (!ready()) throw error;
      await tick();
    }
  }

  // No pause of its own: an uncapped poll inside a loop over cases.
  for (let i = 0; i < cases.length; i++) {
    if (cases[i] === undefined) return;
    cases[i]?.();
    while (!ready()) await tick();
  }

  await Effect.runPromise(Effect.fail("no").pipe(Effect.retry(Schedule.spaced(10))));
}
