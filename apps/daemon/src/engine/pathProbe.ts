import { statSync } from "node:fs";
import { join } from "node:path";
import { workingTreeTooLong } from "../git/windowsPaths.ts";

/** What is at a path a user registers as a Workspace. */
export interface PathProbe {
  readonly isDirectory: boolean;
  readonly isGitRepo: boolean;
  /** Why git can't work in this repository on this Host. */
  readonly gitRefusal?: string;
}

export const probePath = (path: string, os: string = process.platform): PathProbe | null => {
  try {
    if (!statSync(path).isDirectory()) return { isDirectory: false, isGitRepo: false };
  } catch {
    return null;
  }

  try {
    statSync(join(path, ".git"));
  } catch {
    return { isDirectory: true, isGitRepo: false };
  }

  const gitRefusal = workingTreeTooLong(os, path);

  return gitRefusal === null
    ? { isDirectory: true, isGitRepo: true }
    : { isDirectory: true, isGitRepo: true, gitRefusal };
};
