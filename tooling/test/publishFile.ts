import { renameSync, writeFileSync } from "node:fs";

/** Writes `path` in one step for a reader in another process, which never sees it empty or half-written. */
export const publishFile = (path: string, value: string) => {
  writeFileSync(`${path}.tmp`, value);
  renameSync(`${path}.tmp`, path);
};
