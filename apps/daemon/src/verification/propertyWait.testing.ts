/**
 * Polls inside a property. Unlike other polls it gives up: a property must reject, not outlast the
 * test, for fast-check to shrink the case and print its regression entry. 10 s is only a hang guard.
 */
export const settlesInProperty = async (
  done: () => Promise<boolean>,
  what: () => string | Promise<string>,
  everyMs = 5
) => {
  const deadline = performance.now() + 10_000;

  // oxlint-disable-next-line polaris/no-capped-poll -- the property has to reject to shrink
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error(`never settled: ${await what()}`);
    await Bun.sleep(everyMs);
  }
};
