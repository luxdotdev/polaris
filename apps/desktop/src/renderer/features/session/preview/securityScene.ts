/**
 * Gated security Models in the preview (ENG-1084): "security" is an idle Claude Code session with
 * CVP and Daybreak granted; "security-new" and "security-denied" are the new-session page,
 * the latter on accounts without Daybreak (and so without Mythos listed).
 */
import { MODELS } from "./fixtureData.ts";

export const SECURITY_SCENES = ["security", "security-new", "security-denied"] as const;

export type SecurityScene = (typeof SECURITY_SCENES)[number];

export const isSecurityScene = (scene: string): scene is SecurityScene =>
  SECURITY_SCENES.some((s) => s === scene);

const SECURITY_IDS: ReadonlySet<string> = new Set([
  "opus",
  "sonnet",
  "claude-opus-5",
  "claude-sonnet-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-mythos-5-2",
  "gpt-daybreak-blue-latest",
]);

const MYTHOS = {
  id: "claude-mythos-5-2",
  name: "Mythos 5.2",
  description: null,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  defaultEffort: null,
  isDefault: false,
};

const gateOf = (id: string) => {
  if (id === "gpt-daybreak-blue-latest") return "daybreak" as const;

  return id.startsWith("claude-mythos-") ? ("mythos" as const) : null;
};

/** The scene's `harness.models` answer: its Models flagged, and the account's access. */
export const securityModels = (scene: SecurityScene, harness: "claude" | "codex") => {
  const granted = scene !== "security-denied";
  const listed = harness === "claude" && granted ? [MYTHOS, ...MODELS.claude] : MODELS[harness];

  return {
    models: listed.map((m) => ({ ...m, security: SECURITY_IDS.has(m.id), gate: gateOf(m.id) })),
    access: granted
      ? { daybreak: "granted" as const, cvp: "granted" as const }
      : { daybreak: "notGranted" as const, cvp: "unknown" as const },
  };
};
