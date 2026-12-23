import { dirname, relative, sep } from "node:path";
import type { UsageIndexOptions } from "./UsageIndex.ts";

export const usageWatchFixture = (platform: NodeJS.Platform = "win32") => {
  const opened: Array<{ path: string; recursive: boolean }> = [];
  const active = new Map<string, (event: string, path: string) => void>();

  const watch: UsageIndexOptions["watch"] = {
    platform,
    open: (path, recursive, changed) => {
      opened.push({ path, recursive });
      active.set(path, changed);

      return () => active.delete(path);
    },
  };

  const appendPublished = (path: string) => {
    const covering = opened.find((entry) => {
      if (!entry.recursive) return entry.path === dirname(path);
      const child = relative(entry.path, path);

      return child !== "" && child.split(sep)[0] !== "..";
    });

    const publish = covering === undefined ? undefined : active.get(covering.path);

    if (publish === undefined) throw new Error(`No Usage watch was armed for ${path}`);
    publish("change", path);
  };

  return { watch, opened, appendPublished };
};
