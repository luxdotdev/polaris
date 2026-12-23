/** Before the shortest default test timeout, so the note is printed before the test ends. */
const NOTE_AFTER_MS = 10_000;

/**
 * Names on stderr what a poll without a cap is still waiting for, so a test that times out says what
 * never came. It ends nothing: the test's own timeout does. Returns what to call once the wait is over.
 *
 *   const arrived = stillWaiting(() => "the first frame");
 *   while (frames.length === 0) await Bun.sleep(5);
 *   arrived();
 */
export const stillWaiting = (describe: () => string, afterMs = NOTE_AFTER_MS): (() => void) => {
  const timer = setTimeout(() => {
    console.error(`still waiting after ${afterMs} ms: ${describe()}`);
  }, afterMs);

  return () => clearTimeout(timer);
};
