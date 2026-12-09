import { describe, expect, test } from "bun:test";
import { sessionProviders } from "./sessionProvider.ts";

describe("the providers a session draws on", () => {
  test.each([
    ["claude", "claude-opus-5-5", null, ["claude"]],
    ["codex", "gpt-6.2-sol", null, ["codex"]],
    ["antigravity", "gemini-4-neon", null, ["antigravity"]],
    ["fx", "gpt-6.2-sol", ["codex"], ["codex"]],
    ["fx", "grok/grok-5", ["codex"], ["codex"]],
    ["fx", "gpt-6.2-sol", ["codex", "grok"], []],
    ["fx", "grok/grok-5", ["codex", "grok"], ["grok"]],
    ["fx", "gateway/gpt-6.2-sol", ["codex", "grok"], []],
    ["fx", "gpt-6.2-sol", null, null],
    ["fx", "gpt-6.2-sol", [], null],
    ["opencode", "anthropic/claude-opus-5-5", null, ["claude"]],
    ["opencode", "openai/gpt-5.5", null, ["codex"]],
    ["opencode", "claude-agent/opus", null, ["claude"]],
    ["opencode", "opencode-go/kimi-k3", null, ["opencode"]],
    ["opencode", "opencode/big-pickle", null, []],
    ["opencode", "openrouter/anthropic/claude-sonnet-5.5", null, []],
    ["opencode", null, null, null],
    ["some-new-harness", "x", null, null],
  ] as const)("%p on %p with %p: %p", (harness, model, connectedProviders, providers) => {
    expect(sessionProviders({ harness, model, connectedProviders })).toEqual(providers);
  });
});
