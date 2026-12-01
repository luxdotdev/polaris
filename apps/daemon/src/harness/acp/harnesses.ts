/**
 * How this Host runs each catalogue Harness that speaks ACP. The catalogue
 * entry (name, `minVersion`, setup copy) lives in `@polaris/protocol`; this is
 * the Daemon's side: the binary, its ACP argv, and what its probe may touch.
 * Plain data, so the availability probe and the registry can read it without
 * loading the driver.
 */
import { join } from "node:path";
import type { PermissionMode } from "@polaris/protocol";

export type AcpKind = "gemini" | "copilot" | "cursor";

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
  /** Its own session mode ids per permission mode, where `MODE_IDS` would pick a wrong one. */
  readonly modeIds?: Partial<Record<PermissionMode, ReadonlyArray<string>>>;
  /** Permission modes it can't keep, with the reason a user reads; a session is refused them. */
  readonly refusedModes?: Partial<Record<PermissionMode, string>>;
  /** Its permission requests name MCP server and tool as `permissions.ts` reads them. */
  readonly preApprovesPolarisTools?: true;
}

export const GEMINI: AcpHarness = {
  kind: "gemini",
  binary: "gemini",
  binaryEnv: "POLARIS_GEMINI",
  acpArgs: ["--acp"],
  configDir: (env, home) => join(env.GEMINI_CLI_HOME || home, ".gemini"),
  // `gemini --version` writes `~/.gemini/projects.json` temp files.
  scratchHomeEnv: "GEMINI_CLI_HOME",
  // `--resume` takes "latest" or a list index, not a session id.
  resumeArgs: null,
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

/**
 * Cursor CLI's modes are `agent`, `plan` and `ask` (no edits or commands), measured on
 * 2026.12.01. `agent` applies edits without asking and asks for commands outside its
 * allowlist: auto-edits. Supervised, which asks before edits, is refused.
 */
export const CURSOR: AcpHarness = {
  kind: "cursor",
  binary: "cursor-agent",
  binaryEnv: "POLARIS_CURSOR",
  // A subcommand `--help` doesn't list; `cursor-agent acp --help` shows it.
  acpArgs: ["acp"],
  configDir: (env, home) => env.CURSOR_CONFIG_DIR || join(home, ".cursor"),
  // `cursor-agent --version` writes `cli-config.json` into it.
  scratchHomeEnv: "CURSOR_CONFIG_DIR",
  // ACP sessions live in `~/.cursor/acp-sessions`, which the TUI's `--resume` doesn't read.
  resumeArgs: null,
  modeIds: { plan: ["plan"], "auto-edits": ["agent"], auto: ["agent"], "full-access": ["agent"] },
  preApprovesPolarisTools: true,
  refusedModes: {
    supervised:
      "Cursor CLI applies edits without asking: pick auto-edits, auto, full access or plan.",
  },
};

export const ACP_HARNESSES: ReadonlyArray<AcpHarness> = [GEMINI, COPILOT, CURSOR];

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
  "full-access": ["yolo", "bypassPermissions", "agent-full-access", "allow-all"],
};
