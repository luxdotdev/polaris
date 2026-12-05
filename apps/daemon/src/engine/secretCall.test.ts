import { describe, expect, test } from "bun:test";
import { TurnId, TurnItem } from "@polaris/protocol";
import { findSecretCall } from "./secretCall.ts";
import type { Progress } from "./runtime.ts";

const execute = (id: string): Progress => ({
  turnId: TurnId.make("t1"),
  subagentId: null,
  item: TurnItem.cases.ToolCall.make({
    id,
    startedAt: null,
    name: "execute",
    input: { code: "tools.polaris.request_secret({})" },
    output: null,
    status: "running",
  }),
});

describe("OpenCode's caller (ENG-1141)", () => {
  const items = new Map([["exec-main", execute("exec-main")]]);
  const asked = { id: null, arguments: {}, own: "ses_main" };

  test.each([
    ["the Turn's own takes its running execute call", "ses_main", "exec-main"],
    ["a Subagent's never takes the Turn's call", "ses_child", undefined],
  ])("%s", (_, caller, found) => {
    expect(findSecretCall(items, { ...asked, caller }, new Set())?.item.id).toBe(found);
  });
});
