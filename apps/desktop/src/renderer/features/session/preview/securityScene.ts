/**
 * Gated security Models in the preview (ENG-1084): "security" is an idle Claude Code session with
 * CVP and Daybreak granted; "security-new" and "security-denied" are the new-session page,
 * the latter on accounts without Daybreak (and so without Mythos listed). "daybreak" and
 * "daybreak-denied" are a Codex session whose Models report Daybreak per Model (ADR 0147).
 */
import { Workspace } from "@polaris/protocol";
import type { AppState } from "../../../store/store.ts";
import { MODELS } from "./fixtureData.ts";
import { workspace } from "./fixtures.ts";

export const SECURITY_SCENES = [
  "security",
  "security-new",
  "security-denied",
  "daybreak",
  "daybreak-denied",
  "fork-daybreak",
] as const;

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

/** Codex Models that take Daybreak, as `model/list` reported them on 2026-12-15 (ADR 0147). */
const TAKES_DAYBREAK: ReadonlySet<string> = new Set(["gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol"]);

/** A Daemon after ADR 0147: no alias row, and each Model says whether it takes Daybreak. */
const perModel = (granted: boolean) =>
  MODELS.codex
    .filter((m) => m.id !== "gpt-daybreak-blue-latest")
    .map((m) => {
      if (!TAKES_DAYBREAK.has(m.id)) return { ...m, daybreak: "unavailable" as const };

      return { ...m, daybreak: granted ? ("available" as const) : ("enrollmentRequired" as const) };
    });

const isDaybreakScene = (scene: SecurityScene) =>
  scene === "daybreak" || scene === "daybreak-denied" || scene === "fork-daybreak";

/** The Daybreak scenes' shots name only synthetic places: this Workspace, and the Host below. */
export const daybreakFolder = (scene: string): Workspace | null =>
  isSecurityScene(scene) && isDaybreakScene(scene)
    ? new Workspace({
        id: workspace.id,
        isGitRepo: workspace.isGitRepo,
        hidden: workspace.hidden,
        registeredAt: workspace.registeredAt,
        name: "lighthouse",
        path: "/Users/sam/code/lighthouse",
        worktreeRoot: "/Users/sam/code/lighthouse.worktrees",
      })
    : null;

const daybreakHost = (state: AppState): AppState => ({
  ...state,
  hosts: state.hosts.map((h) => ({ ...h, label: "Studio Mini" })),
});

/** `fork-daybreak`: the shown session runs with Daybreak, so its Fork dialog starts with it on. */
const withDaybreakOn = (state: AppState, sessionId: string): AppState => ({
  ...state,
  hostModels: Object.fromEntries(
    Object.entries(state.hostModels).map(([key, host]) => {
      const entry = host.sessions.get(sessionId);

      if (entry === undefined) return [key, host];
      const sessions = new Map(host.sessions);

      sessions.set(sessionId, { ...entry, session: { ...entry.session, daybreak: true } });

      return [key, { ...host, sessions }];
    })
  ),
  sessions: Object.fromEntries(
    Object.entries(state.sessions).map(([key, model]) => [
      key,
      model.session?.id === sessionId
        ? { ...model, session: { ...model.session, daybreak: true } }
        : model,
    ])
  ),
});

/** The scene's `harness.models` answer: its Models flagged, and the account's access. */
export const securityModels = (scene: SecurityScene, harness: "claude" | "codex") => {
  const granted = scene !== "security-denied" && scene !== "daybreak-denied";

  if (harness === "codex" && isDaybreakScene(scene))
    return {
      models: perModel(granted).map((m) => ({ ...m, security: false, gate: null })),
      access: granted
        ? { daybreak: "granted" as const, cvp: "unknown" as const }
        : { daybreak: "notGranted" as const, cvp: "unknown" as const },
    };
  const listed = harness === "claude" && granted ? [MYTHOS, ...MODELS.claude] : MODELS[harness];

  return {
    models: listed.map((m) => ({ ...m, security: SECURITY_IDS.has(m.id), gate: gateOf(m.id) })),
    access: granted
      ? { daybreak: "granted" as const, cvp: "granted" as const }
      : { daybreak: "notGranted" as const, cvp: "unknown" as const },
  };
};

/** A Daybreak scene's store: its synthetic Host, and on `fork-daybreak` the shown session on Daybreak. */
export const daybreakState = (scene: string, state: AppState, shown: string | undefined) =>
  scene === "fork-daybreak" && shown !== undefined
    ? withDaybreakOn(daybreakHost(state), shown)
    : daybreakHost(state);
