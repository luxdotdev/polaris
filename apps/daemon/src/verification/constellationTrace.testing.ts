/** The batches a Constellation model test exports for `scripts/replay-constellation.ts`. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DomainEvent, SessionId } from "@polaris/protocol";
import { HOST } from "../engine/constellation.testing.ts";

/**
 * One committed decision with the settlement context it was decided under. `commanded` is false
 * for what the Daemon's journal decided on its own; without both, a settlement can't replay.
 */
export const traceBatch = (
  events: ReadonlyArray<DomainEvent>,
  commanded = true,
  offlineSessionIds: Iterable<SessionId> = []
) => ({
  hostId: String(HOST),
  events,
  context: { offlineSessionIds: [...offlineSessionIds], commanded },
});

export type TraceBatch = ReturnType<typeof traceBatch>;

export const traceJson = (batches: ReadonlyArray<TraceBatch>) =>
  JSON.stringify({ version: 1, ownerHostId: HOST, batches });

export const writeTrace = (name: string, batches: ReadonlyArray<TraceBatch>) => {
  const dir = process.env.POLARIS_TRACE_DIR;

  if (dir === undefined) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), traceJson(batches));
};
