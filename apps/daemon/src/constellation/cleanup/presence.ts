import { lstatSync } from "node:fs";
import { Predicate } from "effect";

/** Whether a filesystem error says nothing is there; any other one says nothing either way. */
export const isAbsence = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") && (cause.code === "ENOENT" || cause.code === "ENOTDIR");

/** What is at `path` itself; "unknown" when that can't be read, such as in a closed directory. */
export const presenceAt = (
  path: string,
  lstat: (path: string) => { readonly isSymbolicLink: () => boolean } = lstatSync
): "present" | "symlink" | "absent" | "unknown" => {
  try {
    return lstat(path).isSymbolicLink() ? "symlink" : "present";
  } catch (cause) {
    return isAbsence(cause) ? "absent" : "unknown";
  }
};
