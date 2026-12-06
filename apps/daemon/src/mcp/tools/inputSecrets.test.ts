import { expect, test } from "bun:test";
import { Schema } from "effect";
import { workerBinding } from "../testing.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { idempotency } from "./idempotency.ts";
import { requestTools } from "./requests.ts";
import { requestSecretTool } from "./secret.ts";
import { settingsTool } from "./settings.ts";

const PLANTED = "sk-live-PLANTED-9f3a1c";

const tools = [
  ...requestTools(workerBinding.sessionId, unavailableSessions, idempotency()),
  settingsTool(workerBinding.sessionId, unavailableSessions),
  requestSecretTool(workerBinding.sessionId, unavailableSessions, idempotency()),
];

const call = (name: string, input: Schema.Json) => {
  const tool = tools.find((entry) => entry.name === name);

  if (!tool) throw new Error(`No ${name} tool`);

  return tool.call(input);
};

const url = "https://api.example.test/v1";

test.each([
  ["send_request", { method: "GET", url, headers: { Authorization: [`Bearer ${PLANTED}`] } }],
  ["send_request", { method: PLANTED, url }],
  ["send_request", { method: "GET", url: { token: PLANTED } }],
  ["send_request", { method: "GET", url, body: { password: PLANTED } }],
  ["send_request", { method: "GET", url, requestId: [PLANTED] }],
  ["send_request", { method: "GET", url, [PLANTED]: true }],
  ["settings", { verb: PLANTED }],
  ["settings", { verb: "set", key: "github.token", scope: { secret: PLANTED }, value: PLANTED }],
  ["settings", { verb: "set", key: [PLANTED], scope: "user", value: PLANTED }],
  ["request_secret", { label: PLANTED.repeat(5), reason: "Deploy" }],
  ["request_secret", { label: "API key", reason: "Deploy", placeholder: PLANTED.repeat(5) }],
  ["request_secret", { label: "API key", reason: "Deploy", delivery: PLANTED }],
  ["request_secret", { label: "API key", reason: "Deploy", value: PLANTED }],
  ["request_secret", { label: "API key", reason: { token: PLANTED } }],
] satisfies ReadonlyArray<[string, Schema.Json]>)(
  "%s never echoes a planted secret in its refusal (%#)",
  async (name, input) => {
    const result = await call(name, input);
    const everything = JSON.stringify(result);

    expect(result.isError).toBe(true);
    expect(everything).toContain("E-INPUT");
    expect(everything).not.toContain("PLANTED");
  }
);

test("a refusal still says the kind and size of what it got", async () => {
  const result = await call("send_request", { method: "GET", url, body: 42 });

  expect(JSON.stringify(result)).toContain("body got a number");
});
