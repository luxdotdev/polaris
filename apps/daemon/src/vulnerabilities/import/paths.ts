/** Where a report's paths are in the Workspace, and the short digests imports key on. */
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** `file:///w/src/a.ts` or `src%20x/a.ts` as a path; the text itself when it isn't a URI. */
const pathOfUri = (uri: string): string => {
  if (/^file:/i.test(uri)) {
    try {
      return fileURLToPath(uri);
    } catch {
      return uri;
    }
  }

  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
};

/**
 * A report's location as a path relative to `root` (the Workspace): a relative one as given,
 * resolved against its base when the report names one; an absolute one outside `root` as is.
 */
export const workspacePath = (uri: string, base: string | null, root: string | null): string => {
  const path = pathOfUri(uri);
  const based = base === null || isAbsolute(path) ? path : join(pathOfUri(base), path);

  if (!isAbsolute(based)) return based.replaceAll("\\", "/").replace(/^\.\//, "");

  if (root === null) return based;
  const inside = relative(root, based);

  return inside === "" || inside.startsWith("..") || isAbsolute(inside) ? based : inside;
};

/** A short sha256 of `parts`, for fingerprints built from text. */
export const shortDigest = (parts: ReadonlyArray<string>) =>
  new Bun.CryptoHasher("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);
