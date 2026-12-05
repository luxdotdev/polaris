import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { callClaudeTool } from "../../harness/claude/constellation.ts";
import { SecretOutcome, type SecretRequestInput } from "../../secrets/requests.ts";
import { sessionTools } from "../sessions/index.ts";
import { requestSecretTool } from "./secret.ts";
import type { McpCallMeta } from "./shared.ts";

const asked = (meta: McpCallMeta | undefined) => {
  const calls: Array<SecretRequestInput["call"]> = [];

  const sessions = sessionTools(
    // SAFETY: request_secret reads no history; only requestSecret is called.
    {} as Parameters<typeof sessionTools>[0],
    undefined,
    (_id, input) =>
      Effect.sync(() => {
        calls.push(input.call);

        return SecretOutcome.Declined();
      })
  );

  const tool = requestSecretTool(SessionId.make("s"), sessions);
  const input = { label: "Tailscale key", reason: "For test VMs" };

  return callClaudeTool(tool, input, meta === undefined ? {} : { _meta: meta }).then(() => calls);
};

describe("request_secret names its call (ENG-1141)", () => {
  test.each([
    ["Claude Code's tool-use id", { "claudecode/toolUseId": "toolu_1" }, "toolu_1"],
    ["no _meta", undefined, null],
    ["an empty id", { "claudecode/toolUseId": "" }, null],
  ])("%s", async (_, meta, id) => {
    expect(await asked(meta)).toEqual([
      { id, arguments: { label: "Tailscale key", reason: "For test VMs" } },
    ]);
  });
});
