/** What a phone may offer for a request the Harness didn't fully describe (V-542). */
import { expect, test } from "bun:test";
import { liveRequest, needsYouBody, showsRequest } from "@polaris/protocol/relay";
import { BrowserApprovals } from "../cli/mcpGateway/browserIdentity.ts";
import { CURSOR } from "./acp/harnesses.ts";
import { permissionPolicy } from "./acp/permissions.ts";
import { approvalPrompts } from "./codex/approvalPrompts.ts";
import { permissionPrompt } from "./opencode/mapping.ts";

const codex = (command: string | null) => {
  const asked = approvalPrompts.get("item/commandExecution/requestApproval")?.({
    threadId: "t",
    turnId: "u",
    itemId: "i",
    reason: "Allow network access",
    command,
  });

  if (!asked) throw new Error("Codex's request parses");

  return asked.prompt;
};

interface ShellInput {
  readonly command: string | ReadonlyArray<string>;
}

const acp = (rawInput: ShellInput | undefined) =>
  permissionPolicy(
    CURSOR,
    "supervised",
    {
      sessionId: "s",
      options: [],
      toolCall: { toolCallId: "id", title: "Run a script", kind: "execute", rawInput },
    },
    undefined,
    new Set(),
    new BrowserApprovals()
  ).describe();

const opencode = (...resources: ReadonlyArray<string>) =>
  permissionPrompt({ id: "p", sessionID: "s", action: "shell", resources, metadata: {} });

test.each([
  ["Codex, typing into a running command or asking for the network", codex(null)],
  [
    "an ACP agent, giving arguments whose bounds a joined line loses",
    acp({ command: ["rm", "a b"] }),
  ],
  ["an ACP agent, giving no input", acp(undefined)],
  ["OpenCode, giving several resources", opencode("echo a", "echo b")],
  ["OpenCode, giving any command", opencode("*")],
])("%s: the phone opens the app instead of offering Approve", (_, prompt) => {
  const request = { ...prompt, textExact: true };

  expect(prompt.kind).toBe("command");
  expect(showsRequest(needsYouBody(request), request)).toBe(false);
  expect(liveRequest(request, []).whole).toBe(false);
});

test.each([
  ["Codex", codex("git push")],
  ["an ACP agent", acp({ command: "git push" })],
  ["OpenCode", opencode("git push")],
])("%s: a whole command is answered from the phone", (_, prompt) => {
  const request = { ...prompt, textExact: true };

  expect(needsYouBody(request)).toBe("git push");
  expect(showsRequest("git push", request)).toBe(true);
  expect(liveRequest(request, [])).toEqual({ line: "git push", whole: true });
});
