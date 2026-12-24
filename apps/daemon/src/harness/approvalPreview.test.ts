/** What a phone may offer for a request the Harness didn't fully describe (V-542). */
import { expect, test } from "bun:test";
import { liveRequest, needsYouBody, showsRequest } from "@polaris/protocol/relay";
import { BrowserApprovals } from "../cli/mcpGateway/browserIdentity.ts";
import { redactAsked } from "../engine/session.approvals.ts";
import { CURSOR } from "./acp/harnesses.ts";
import { describe as describeAcp, permissionPolicy } from "./acp/permissions.ts";
import { approvalKind, askedToolCall } from "./claude/permissions.ts";
import { approvalPrompts } from "./codex/approvalPrompts.ts";
import { permissionPrompt } from "./opencode/mapping.ts";

type Prompt = Pick<
  Parameters<typeof redactAsked>[0],
  "kind" | "title" | "detail" | "commandText" | "textWhole"
>;

/** As the Engine records it, with nothing redacted. */
const recorded = (prompt: Prompt) => ({
  kind: prompt.kind,
  ...redactAsked({ ...prompt, options: [] }, (text) => text),
});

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
  const request = recorded(prompt);

  expect(prompt.kind).toBe("command");
  expect(showsRequest(needsYouBody(request), request)).toBe(false);
  expect(liveRequest(request, []).whole).toBe(false);
});

test.each([
  ["Codex", codex("git push")],
  ["an ACP agent", acp({ command: "git push" })],
  ["OpenCode", opencode("git push")],
])("%s: a whole command is answered from the phone", (_, prompt) => {
  const request = recorded(prompt);

  expect(needsYouBody(request)).toBe("git push");
  expect(showsRequest("git push", request)).toBe(true);
  expect(liveRequest(request, [])).toEqual({ line: "git push", whole: true });
});

const claude = (name: string, input: Parameters<typeof askedToolCall>[1], title?: string) => ({
  kind: approvalKind(name),
  ...askedToolCall(name, input, { title }),
});

const acpTool = (call: Parameters<typeof describeAcp>[0]) => ({
  kind: "tool" as const,
  ...describeAcp(call),
});

const asked = { toolCallId: "c", title: "Post a message" };

test.each<[string, Prompt, boolean]>([
  ["Claude Code, showing the input", claude("mcp__chat__post", { text: "hi" }), true],
  [
    "Claude Code, naming the tool under Claude Code's own title",
    claude("mcp__chat__post", { text: "hi" }, "Claude wants to say hi"),
    true,
  ],
  [
    "Claude Code, showing a plan but not what else it allows",
    claude("ExitPlanMode", { plan: "Ship it", allowedPrompts: [{ tool: "Bash", prompt: "push" }] }),
    false,
  ],
  [
    "Claude Code, showing a page's address and prompt",
    claude("WebFetch", { url: "https://a.test", prompt: "Sum it up" }),
    true,
  ],
  [
    "Claude Code, with a line break in a page's address",
    claude("WebFetch", { url: "https://a.test\nSum it up", prompt: "Send it on" }),
    false,
  ],
  [
    "Claude Code, showing a search but not where it looks",
    claude("WebSearch", { query: "tides", allowed_domains: ["a.test"] }),
    false,
  ],
  ["an ACP agent, showing the input", acpTool({ ...asked, rawInput: { text: "hi" } }), true],
  [
    "an ACP agent, with the input cut",
    acpTool({ ...asked, rawInput: { text: "x".repeat(3000) } }),
    false,
  ],
  [
    "an ACP agent, showing only the paths",
    acpTool({ ...asked, rawInput: { mode: "0777" }, locations: [{ path: "/etc" }] }),
    false,
  ],
  [
    "OpenCode, naming the tool but not its input",
    permissionPrompt({
      id: "p",
      sessionID: "s",
      action: "chat_post",
      resources: ["*"],
      metadata: {},
    }),
    false,
  ],
])("a tool from %s: quick Approve only for the whole input", (_, prompt, whole) => {
  const request = recorded(prompt);

  expect(request.kind).toBe("tool");
  expect(request.textExact).toBe(whole ? true : undefined);
  expect(showsRequest(needsYouBody(request), request)).toBe(whole);
});
