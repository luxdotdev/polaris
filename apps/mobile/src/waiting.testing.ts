/** Waiting in tests for what happened, never for a stretch of time. */

/** Only a hang reaches it: a wait ends as soon as its condition holds. */
const HANG_MS = 20_000;

/** The timeout for a test that waits here, over the guard above so that names what never came. */
export const WAITING_TEST_MS = 30_000;

/** Resolves once `ok` holds; `what` says what never happened. */
export const eventually = async (what: string, ok: () => boolean): Promise<void> => {
  const hung = Date.now() + HANG_MS;

  while (!ok()) {
    if (Date.now() > hung) throw new Error(`never happened: ${what}`);
    await Bun.sleep(2);
  }
};
