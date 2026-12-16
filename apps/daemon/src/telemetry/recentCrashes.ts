/** Local Feedback prompts, separate from the consent-gated Diagnostics queue (ADR 0148). */
import { join } from "node:path";
import { MAX_RECENT_CRASHES, RecentDaemonCrashes } from "@polaris/protocol";
import { readPrivateFile, replacePrivateFile } from "@polaris/telemetry/send/files";
import { Effect, Schema } from "effect";
import { monitorFatalErrors, type ProcessErrorTarget } from "./diagnostics/fatal.ts";

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(RecentDaemonCrashes));

const week = 7 * 24 * 60 * 60 * 1000;

const read = (path: string, now: number): typeof RecentDaemonCrashes.Type => {
  try {
    const body = readPrivateFile(path, 4096);

    return body === undefined ? [] : decode(body).filter(({ at }) => at <= now && now - at < week);
  } catch {
    return [];
  }
};

/** Snapshot the previous Daemons' crashes once, under the Daemon lock. */
export const watchDaemonCrashes = Effect.fnUntraced(function* (
  root: string,
  target: ProcessErrorTarget = process
) {
  const path = join(root, "recent-crashes.json");
  const previous = read(path, Date.now());

  const detach = monitorFatalErrors((_, stack) => {
    if (stack === null) return false;
    // SAFETY: this literal resolves to the bundled module typed below.
    // oxlint-disable-next-line typescript/no-require-imports -- Fatal listeners cannot await import(); keep hashing out of startup.
    const { signatureOf } = require("./fatalSignature.ts") as typeof import("./fatalSignature.ts");
    const signature = signatureOf(stack);

    if (signature === null) return false;
    const at = Date.now();
    const crashes = [...read(path, at), { at, signature }].slice(-MAX_RECENT_CRASHES);
    replacePrivateFile(path, JSON.stringify(crashes));

    return true;
  }, target);

  yield* Effect.addFinalizer(() => Effect.sync(detach));

  return previous;
});
