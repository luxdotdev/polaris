/**
 * Bundles the browser client. Imported as a macro, so a built server carries the bundle inline;
 * the bundler can't nest `Bun.build`, so it runs the CLI.
 */
export const clientBundle = (): string => {
  const entry = new URL("./client.ts", import.meta.url).pathname;

  const built = Bun.spawnSync([
    process.execPath,
    "build",
    entry,
    "--target=browser",
    "--format=esm",
    "--minify",
  ]);

  if (built.exitCode !== 0)
    throw new Error(`Account Settings' client didn't build: ${built.stderr.toString()}`);

  return built.stdout.toString();
};
