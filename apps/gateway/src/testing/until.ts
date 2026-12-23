/** Polls `check` every 20 ms until it holds; the test's own timeout is the only limit. */
export const until = async (check: () => boolean): Promise<void> => {
  while (!check()) await Bun.sleep(20);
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
