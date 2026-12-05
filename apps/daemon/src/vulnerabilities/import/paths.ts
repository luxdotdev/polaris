/**
 * Where a report's paths are in the Workspace, and the short digests imports key on. Paths are
 * worked on with `/` whatever the Host: a report written on Windows imports on macOS, and back.
 */
import { posix } from "node:path";

const DRIVE = /^\/?([A-Za-z]):(?=\/|$)/;

/** `C:\w\a.ts`, `/C:/w/a.ts` or `/w/a.ts` with `/` and an upper-case drive: `C:/w/a.ts`. */
const slashed = (path: string) =>
  path.replaceAll("\\", "/").replace(DRIVE, (_, drive: string) => `${drive.toUpperCase()}:`);

/** `slashed` with a drive or UNC path rooted at `/`, so `posix` treats it as absolute. */
const rooted = (path: string) => (DRIVE.test(path) ? `/${path}` : path);

const unrooted = (path: string) => (DRIVE.test(path) ? path.replace(/^\//, "") : path);

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** `file:///w/src/a.ts`, `file:///C:/w/a.ts` or `src%20x/a.ts` as a path with `/`. */
const pathOfUri = (uri: string): string => {
  if (/^file:/i.test(uri)) {
    try {
      const url = new URL(uri);
      const path = decoded(url.pathname);

      return slashed(url.hostname === "" ? path : `//${url.hostname}${path}`);
    } catch {
      return uri;
    }
  }

  return slashed(decoded(uri));
};

/**
 * A report's location as a path relative to `root` (the Workspace): a relative one as given,
 * resolved against its base when the report names one; an absolute one outside `root` as is.
 */
export const workspacePath = (uri: string, base: string | null, root: string | null): string => {
  const path = rooted(pathOfUri(uri));

  const based =
    base === null || posix.isAbsolute(path) ? path : posix.join(rooted(pathOfUri(base)), path);

  if (!posix.isAbsolute(based)) return based.replace(/^\.\//, "");

  if (root === null) return unrooted(based);
  const inside = posix.relative(rooted(slashed(root)), based);

  return inside === "" || inside.startsWith("..") ? unrooted(based) : inside;
};

/** A short sha256 of `parts`, for fingerprints built from text. */
export const shortDigest = (parts: ReadonlyArray<string>) =>
  new Bun.CryptoHasher("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);
