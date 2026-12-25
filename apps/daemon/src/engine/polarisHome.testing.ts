import { afterEach, beforeEach } from "bun:test";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";

/**
 * Each test of the calling file gets its own POLARIS_HOME. For files whose Engine saves a secret:
 * a later Engine on the same home would arm it again, and `bun test` alone shares one home.
 */
export const ownPolarisHome = (): void => {
  let home: string;
  let previous: string | undefined;

  beforeEach(() => {
    home = newTempDir("polaris-home-");
    previous = process.env.POLARIS_HOME;
    process.env.POLARIS_HOME = home;
  });

  afterEach(async () => {
    if (previous === undefined) delete process.env.POLARIS_HOME;
    else process.env.POLARIS_HOME = previous;
    await removeTempDirSettled(home);
  });
};
