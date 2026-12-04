/**
 * Gated security Models (ENG-1084): which Models are security-focused, which need an
 * access program (Daybreak on Codex, Mythos on Claude), and the typed refusal when the
 * Harness account lacks it. A gated Model is refused, never swapped for another Model.
 */
import { type ModelGate, type ModelId, modelAccessDenied } from "@polaris/protocol";
import { HarnessError } from "./HarnessDriver.ts";

/** Codex's Daybreak Blue: the one Model a Turn requests the `daybreakBlue` program for. */
export const DAYBREAK_BLUE = "gpt-daybreak-blue-latest";

const SECURITY_MODELS: ReadonlySet<string> = new Set([
  DAYBREAK_BLUE,
  "claude-mythos-5-2",
  "claude-mythos-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
]);

/** The id without Claude Code's context-window suffix (`claude-opus-5-5[1m]`). */
export const baseId = (id: ModelId): string => id.replace(/\[[^\]]*\]$/, "");

/** `id` is the Model's resolved id (Claude Code's `resolvedModel`, not an alias like `opus`). */
export const isSecurityModel = (id: ModelId): boolean => SECURITY_MODELS.has(baseId(id));

/** The program a Model needs; Mythos by its resolved id or Claude Code's `mythos` alias. */
export const gateOf = (id: ModelId | null): ModelGate | null => {
  if (id === null) return null;
  const base = baseId(id);

  if (base === DAYBREAK_BLUE) return "daybreak";

  if (base === "mythos" || base.startsWith("claude-mythos-")) return "mythos";

  return null;
};

/** The refusal for a gated Model the account can't use, as the driver error it travels in. */
export const accessDenied = (harness: string, model: ModelId, gate: ModelGate): HarnessError => {
  const denied = modelAccessDenied(harness, model, gate);

  return new HarnessError({ harness, message: denied.message, denied });
};
