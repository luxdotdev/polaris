/** Waiting in tests for what happened, never for a stretch of time. */
import { stillWaiting } from "../../../tooling/test/stillWaiting.ts";

/** The timeout for a test that waits here: only a hang reaches it, after `what` is on stderr. */
export const WAITING_TEST_MS = 30_000;

/** Resolves once `ok` holds; `what` names it while it is late. */
export const eventually = async (what: string, ok: () => boolean): Promise<void> => {
  const arrived = stillWaiting(() => what);

  while (!ok()) await Bun.sleep(2);

  arrived();
};
