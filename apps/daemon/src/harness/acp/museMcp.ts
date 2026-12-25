import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Effect, Option, Schema } from "effect";
import { HarnessError } from "../HarnessDriver.ts";
import { museConfigDir } from "./harnesses.ts";

const errno = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

const exists = async (path: string) => {
  try {
    await lstat(path);

    return true;
  } catch (error) {
    if (errno(error)) return false;
    throw error;
  }
};

/** Muse's project MCP servers, which it starts in a trusted Workspace. */
export const PROJECT_MCP_FILE = ".mcp.json";

const firstProjectConfig = async (cwd: string, canonical: string): Promise<string | null> => {
  // Cover nested workspaces and symlinked paths, regardless of how Muse locates the Git root.
  for (const base of new Set([resolve(cwd), canonical])) {
    for (let dir = base; ; dir = dirname(dir)) {
      const file = join(dir, PROJECT_MCP_FILE);

      if (await exists(file)) return file;

      if (dir === dirname(dir)) break;
    }
  }

  return null;
};

/** Muse (1.4.28 to 1.5.5) combines project and startup servers in trusted workspaces. */
export const guardMuseWorkspace = Effect.fnUntraced(function* (cwd: string) {
  const { canonical, config } = yield* Effect.tryPromise({
    try: async () => {
      const canonical = await realpath(cwd);

      return { canonical, config: await firstProjectConfig(cwd, canonical) };
    },
    catch: () =>
      new HarnessError({
        harness: "muse",
        message: "Could not check this workspace for .mcp.json. Muse Code did not start.",
      }),
  });

  if (config !== null)
    return yield* new HarnessError({
      harness: "muse",
      message:
        "Muse Code would load this workspace's .mcp.json without asking. Remove the file or choose another Harness.",
    });

  return canonical;
});

const decodeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    })
  )
);

const userServerNames = async () => {
  const path = join(museConfigDir(process.env, homedir()), "settings.json");

  try {
    return Option.map(decodeSettings(await readFile(path, "utf8")), (settings) =>
      Object.keys(settings.mcpServers ?? {})
    );
  } catch (error) {
    return errno(error) ? Option.some([]) : Option.none();
  }
};

// Muse 1.4.28 preserves ASCII letters, digits and underscores in MCP names.
const flattenedPrefix = (name: string) => `${name.replace(/[^A-Za-z0-9_]/gu, "_")}__`;

/** Muse reports flattened names, not a structured MCP server identity. */
export const musePreApprovalServers = Effect.fnUntraced(function* (
  injected: ReadonlyArray<string>
) {
  if (injected.length === 0) return new Set<string>();
  const names = yield* Effect.promise(userServerNames);

  if (Option.isNone(names)) {
    yield* Effect.logWarning(
      "Muse Code MCP pre-approval disabled: could not read user server names"
    );

    return new Set<string>();
  }

  const userPrefixes = names.value.map(flattenedPrefix);
  const eligible = new Set<string>();

  for (const name of injected) {
    const prefix = flattenedPrefix(name);

    if (userPrefixes.some((user) => user.startsWith(prefix) || prefix.startsWith(user)))
      yield* Effect.logWarning(
        `Muse Code MCP pre-approval disabled for ${name}: a user server has a conflicting name`
      );
    else eligible.add(name);
  }

  return eligible;
});
