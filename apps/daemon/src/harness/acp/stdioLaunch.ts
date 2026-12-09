import { readFile } from "node:fs/promises";
import { Schema } from "effect";
import { executableOf } from "../../platform/executable.ts";
import { harnessEnv } from "../environment.ts";

const decodeLaunch = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      command: Schema.String,
      args: Schema.Array(Schema.String),
      env: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    })
  )
);

/** Start a stdio MCP server from its private launch file without exposing its env to Muse. */
export const runMcpStdio = async (file: string | undefined) => {
  if (file === undefined) return 2;

  try {
    const { command, args, env } = decodeLaunch(await readFile(file, "utf8"));

    const serverEnv = {
      ...process.env,
      ...Object.fromEntries(env.map(({ name, value }) => [name, value])),
    };

    return await Bun.spawn([executableOf(command, serverEnv), ...args], {
      env: harnessEnv(serverEnv),
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }).exited;
  } catch {
    console.error("Could not start the stdio MCP server from its private launch file");

    return 1;
  }
};
