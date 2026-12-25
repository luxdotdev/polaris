/** Where a shell command ran, as far as its text says: Harnesses record only where it started. */
import { isAbsolute, resolve } from "node:path";

/** `cd` or `pushd` where a command begins, with its directory when that is plain text. */
const CHANGES_DIRECTORY =
  /(?:^|[\n;&|({]|\b(?:then|do|else)\s)\s*(?:cd|pushd)\b[ \t]*(?:--[ \t]+)?("[^"$`\\]*"|'[^']*'|[^\s"'$`\\;&|<>(){}*?~]+)?(?=[\s;&|)]|$)/g;

const LEADS = /^\s*(?:cd|pushd)\b/;

const unquoted = (text: string) => (/^["']/.test(text) ? text.slice(1, -1) : text);

/**
 * The directories a command started in `cwd` worked in, in order; null when its text doesn't say
 * (`cd "$DIR"`, `cd -`). A command that opens with `cd` never worked in `cwd` itself.
 */
export const commandDirectories = (command: string, cwd: string): ReadonlyArray<string> | null => {
  if (!isAbsolute(cwd)) return null;
  const directories = LEADS.test(command) ? [] : [cwd];
  let current = cwd;

  for (const [, target] of command.matchAll(CHANGES_DIRECTORY)) {
    if (target === undefined || target === "-") return null;
    current = resolve(current, unquoted(target));
    directories.push(current);
  }

  return directories.length === 0 ? null : directories;
};
