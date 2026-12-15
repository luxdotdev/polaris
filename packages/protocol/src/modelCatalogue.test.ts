import { describe, expect, test } from "bun:test";
import { HARNESS_CATALOGUE } from "./harnesses.ts";
import {
  CATALOGUE_MODELS,
  canonicalModelId,
  isCatalogueModel,
  MODEL_CATALOGUE,
  RETIRED_MODEL_IDS,
} from "./modelCatalogue.ts";

describe("MODEL_CATALOGUE and canonicalModelId", () => {
  test("every Harness in HARNESS_CATALOGUE has canonical entries in MODEL_CATALOGUE", () => {
    for (const harness of HARNESS_CATALOGUE) {
      const models = MODEL_CATALOGUE[harness.kind];
      expect(models.length).toBeGreaterThan(0);

      for (const model of models) expect(canonicalModelId(model)).toBe(model);
    }

    expect(new Set(CATALOGUE_MODELS).size).toBe(CATALOGUE_MODELS.length);
  });

  test.each([
    ["gemini-4-neon-low", "gemini-4-neon"],
    ["gemini-4-neon-medium", "gemini-4-neon"],
    ["gemini-4-neon-high", "gemini-4-neon"],
    ["gemini-4-neon-xhigh", "gemini-4-neon"],
    ["gemini-4-carbon-low", "gemini-4-carbon"],
    ["gemini-4-hydrogen-xhigh", "gemini-4-hydrogen"],
    ["gemini-4-argon-high", "gemini-4-argon"],
    ["gemini-4-neon-high-fast", "gemini-4-neon-fast"],
    ["claude-opus-5-5-high", "claude-opus-5-5"],
    ["claude-opus-5-5[1m]", "claude-opus-5-5"],
    ["claude-opus-5-5[1m]-fast", "claude-opus-5-5-fast"],
    ["claude-opus-5.5", "claude-opus-5-5"],
    ["claude-opus-5.5-high", "claude-opus-5-5"],
    ["claude-sonnet-4-6[thinking=true,context=200k,effort=medium]", "claude-sonnet-4-6"],
    ["composer-2.5[fast=true]", "composer-2.5"],
    ["auto-smart[optimize_for=balanced]", "auto-smart"],
    ["anthropic/claude-opus-5-5", "claude-opus-5-5"],
    ["openrouter/anthropic/claude-opus-5-5", "claude-opus-5-5"],
    ["openrouter/google/gemini-4-neon-medium", "gemini-4-neon"],
    ["google-vertex-anthropic/claude-opus-5-5@20261001", "claude-opus-5-5"],
    ["anthropic/claude-opus-4-8@default", "claude-opus-4-8"],
    ["daybreak-blue", "gpt-daybreak-blue-latest"],
    ["daybreak-blue-latest", "gpt-daybreak-blue-latest"],
    ["gpt-5.1-codex-max", "gpt-5.1-codex-max"],
    ["gpt-6.2-sol-fast", "gpt-6.2-sol-fast"],
    ["openai/gpt-5.5-fast", "gpt-5.5-fast"],
    ["mistral/mistral-medium", "mistral-medium"],
    ["qwen3-max", "qwen3-max"],
    ["gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-neon"],
  ])("canonicalModelId(%j) → %j", (input, expected) => {
    expect(canonicalModelId(input)).toBe(expected);
  });

  test("isCatalogueModel recognizes suffixed, prefixed, fast and aliased catalogue Models", () => {
    for (const id of [
      "gemini-4-neon-medium",
      "claude-opus-5-5[1m]",
      "claude-opus-5.5",
      "gpt-6.2-sol-fast",
      "daybreak-blue",
      "openrouter/google/gemini-4-carbon-high",
    ])
      expect(isCatalogueModel(id)).toBe(true);

    for (const id of ["custom-finetune", "claude-unknown", ""])
      expect(isCatalogueModel(id)).toBe(false);
  });

  test("the retired Daybreak ids are offered by no Harness but still known for past Usage", () => {
    for (const id of RETIRED_MODEL_IDS) {
      for (const models of Object.values(MODEL_CATALOGUE)) expect(models).not.toContain(id);
      expect(CATALOGUE_MODELS).toContain(id);
      expect(isCatalogueModel(id)).toBe(true);
    }
  });
});
