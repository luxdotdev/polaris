import { describe, expect, test } from "bun:test";
import { CATALOGUE_MODELS } from "@polaris/protocol";
import { TELEMETRY_MODEL_CATALOGUE } from "@polaris/telemetry";
import { labOf } from "./labs";

describe("labOf", () => {
  test("every catalogue Model has a lab", () => {
    const missing = CATALOGUE_MODELS.filter((model) => labOf(model) === null);

    expect(missing).toEqual([]);
  });

  test("every Model a Report can name, except custom, has a lab", () => {
    const missing = TELEMETRY_MODEL_CATALOGUE.filter((model) => labOf(model) === null);

    expect(missing).toEqual([]);
  });

  test("effort, fast and provider forms resolve to the Model's lab", () => {
    expect(labOf("gemini-4-neon-high")).toBe("Google");
    expect(labOf("claude-opus-5-5-fast")).toBe("Anthropic");
    expect(labOf("openrouter/x-ai/grok-4.7")).toBe("xAI");
    expect(labOf("o3-mini")).toBe("OpenAI");
  });

  test("custom has no lab", () => {
    expect(labOf("custom")).toBeNull();
  });
});
