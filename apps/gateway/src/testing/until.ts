/** Polls `check` every 20 ms until it holds, or fails after `timeoutMs`, a hang guard. */
export const until = async (check: () => boolean, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (!check()) {
    if (Date.now() > deadline) throw new Error(`not true within ${timeoutMs} ms`);
    await Bun.sleep(20);
  }
};

/** What a promise rejected with, or null if it resolved. */
export const rejection = async <A>(promise: Promise<A>): Promise<Error | null> => {
  try {
    await promise;

    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};
