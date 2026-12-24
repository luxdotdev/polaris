/** What tells one file from another, from a `{ bigint: true }` stat. */
export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/**
 * Whether two stats are of one file. Windows file ids pass 2^53: as numbers, two files can
 * compare equal, so this takes only bigint stats.
 */
export const sameFile = (a: FileIdentity, b: FileIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino;
