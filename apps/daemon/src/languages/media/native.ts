import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { sep } from "node:path";
import { LanguageError } from "@polaris/protocol";
import { hasOpenat, openAt } from "../../platform/openat.ts";

const failure = () =>
  new LanguageError({
    reason: "invalid-input",
    message: "Media path could not be opened safely",
    retryable: false,
  });

function openChild(directory: number, name: string, isDirectory: boolean) {
  if (!hasOpenat())
    throw new LanguageError({
      reason: "unsupported-platform",
      message: "Host media requires descriptor-relative file access",
      retryable: false,
    });

  const fd = openAt(directory, name, isDirectory);

  if (fd === null) throw failure();

  return fd;
}

/** Every component is opened beneath a held directory, with symlink following disabled. */
export function openPinned(root: string, canonical: string) {
  const parts = canonical.split(sep).filter(Boolean);

  if (parts.length > 128) throw failure();
  const rootDepth = root.split(sep).filter(Boolean).length;
  const descriptors = new Set<number>();
  let parent = openSync(sep, constants.O_RDONLY | constants.O_DIRECTORY);
  let rootFd = rootDepth === 0 ? parent : undefined;
  descriptors.add(parent);

  const close = () => {
    for (const descriptor of descriptors) {
      descriptors.delete(descriptor);
      closeSync(descriptor);
    }
  };

  try {
    for (const [index, part] of parts.entries()) {
      const child = openChild(parent, part, index < parts.length - 1);
      descriptors.add(child);

      if (index + 1 === rootDepth) rootFd = child;

      if (parent !== rootFd) {
        descriptors.delete(parent);
        closeSync(parent);
      }

      parent = child;
    }

    if (rootFd === undefined) throw failure();

    return { fd: parent, root: fstatSync(rootFd, { bigint: true }), close };
  } catch (error) {
    close();
    throw error;
  }
}
