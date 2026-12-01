/**
 * How this Host runs each catalogue Harness that speaks ACP. The catalogue
 * entry (name, `minVersion`, setup copy) lives in `@polaris/protocol`; this is
 * the Daemon's side: the binary, its ACP argv, and what its probe may touch.
 * Plain data, so the availability probe and the registry can read it without
 * loading the driver.
 */
import { join } from "node:path";
import type { PermissionMode } from "@polaris/protocol";
import type * as P from "./protocol.ts";

export type AcpKind = "antigravity" | "copilot";

export interface AcpHarness {
  readonly kind: AcpKind;
  /** The binary on PATH. */
  readonly binary: string;
  /** Overrides the binary (launchd / systemd PATHs often lack nvm or Homebrew). */
  readonly binaryEnv: string;
  /** Arguments that start the Harness as an ACP agent on stdio. */
  readonly acpArgs: ReadonlyArray<string>;
  /**
   * The Harness's own config directory, from the user's home or its override
   * variable. A Host where it doesn't exist has never run the Harness.
   */
  readonly configDir: (env: Readonly<Record<string, string | undefined>>, home: string) => string;
  /**
   * A variable pointing the Harness's state somewhere else. `--version` runs with
   * it set to an empty scratch directory, so probing writes nothing to the user's.
   */
  readonly scratchHomeEnv: string | null;
  /** argv after the binary that reopens a session in the Harness's own TUI; null when it can't. */
  readonly resumeArgs: ((cursor: string) => ReadonlyArray<string>) | null;
  /** Commands the Harness reports that Polaris doesn't offer (a Polaris tool does the job). */
  readonly hiddenCommands?: ReadonlyArray<string>;
  /**
   * Tool calls Polaris allows itself under every permission mode, as Codex does: `visualize`, and
   * `polaris_desktop`, whose apps Polaris gates itself. Matched on how this Harness names them.
   */
  readonly preApproved?: (toolCall: P.ToolCallFields) => boolean;
}

/** agy names an MCP tool `mcp_<server>_<tool>` in its tool calls and permission requests. */
const AGY_PRE_APPROVED = /^mcp_(polaris(_\d+)?_visualize|polaris_desktop_\w+)$/;

export const ANTIGRAVITY: AcpHarness = {
  kind: "antigravity",
  binary: "agy",
  binaryEnv: "POLARIS_ANTIGRAVITY",
  acpArgs: ["acp"],
  // Its `--app-data-dir` default under `~/.gemini`; nothing in the environment moves it.
  configDir: (_env, home) => join(home, ".gemini", "antigravity-cli"),
  // `agy --version` writes nothing, even in an empty home.
  scratchHomeEnv: null,
  resumeArgs: (cursor) => ["--conversation", cursor],
  // polaris_browser is the session's browser.
  hiddenCommands: ["browser"],
  preApproved: (toolCall) => AGY_PRE_APPROVED.test(toolCall.name ?? ""),
};

export const COPILOT: AcpHarness = {
  kind: "copilot",
  binary: "copilot",
  binaryEnv: "POLARIS_COPILOT",
  acpArgs: ["--acp"],
  configDir: (env, home) => env.COPILOT_HOME || join(home, ".copilot"),
  scratchHomeEnv: null,
  resumeArgs: (cursor) => [`--resume=${cursor}`],
};

export const ACP_HARNESSES: ReadonlyArray<AcpHarness> = [ANTIGRAVITY, COPILOT];

/**
 * Session mode ids Harnesses use for each permission mode, most specific first.
 * The first one a session offers is selected; with none, Polaris only answers
 * the Harness's permission requests by the mode (see `permissions.ts`).
 */
export const MODE_IDS: Record<PermissionMode, ReadonlyArray<string>> = {
  // Without a plan mode, a session plans under supervised's mode and Polaris asks for every edit.
  plan: ["plan", "architect", "default", "ask", "read-only"],
  supervised: ["default", "ask", "read-only"],
  "auto-edits": ["auto_edit", "autoEdit", "acceptEdits", "accept-edits", "workspace-write"],
  auto: ["auto", "agent", "autopilot"],
  // Last, `auto`: an agent without a full-access mode asks less, and Polaris allows the rest.
  "full-access": ["yolo", "bypassPermissions", "agent-full-access", "allow-all", "auto"],
};

/** The mode a permission mode selects among those a session offers, if any. */
export const modeFor = (mode: PermissionMode, available: ReadonlyArray<string>): string | null =>
  MODE_IDS[mode].find((id) => available.includes(id)) ?? null;
