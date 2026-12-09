import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Give a Muse fixture its own config without touching the user's trust file. */
export const scratchMuseConfig = (root: string) => {
  const previous = process.env.XDG_CONFIG_HOME;
  const dir = join(root, "config", "muse");
  mkdirSync(dir, { recursive: true });
  process.env.XDG_CONFIG_HOME = join(root, "config");
  const trustFile = join(dir, "trust.json");

  return {
    dir,
    trustFile,
    trust: (cwd: string) =>
      writeFileSync(
        trustFile,
        JSON.stringify({
          schema_version: 1,
          projects: { [realpathSync(cwd)]: { decision: "trusted" } },
        })
      ),
    restore: () => {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
    },
  };
};
