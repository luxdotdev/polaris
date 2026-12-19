/**
 * How this Host runs each catalogue Harness that speaks ACP. The catalogue
 * entry (name, `minVersion`, setup copy) lives in `@polaris/protocol`; this is
 * the Daemon's side: the binary, its ACP argv, and what its probe may touch.
 * Plain data, so the availability probe and the registry can read it without
 * loading the driver.
 */
import { join } from "node:path";
import type { PermissionMode } from "@polaris/protocol";
import { Option, Schema } from "effect";
import {
  BROWSER_GATEWAY,
  GATEWAY_NAME,
  GATEWAY_TOOLS,
  parseTarget,
} from "../../cli/mcpGateway/file.ts";
import type * as P from "./protocol.ts";

export type AcpKind = "antigravity" | "copilot" | "cursor" | "fx" | "muse";

export interface AcpHarness {
  readonly kind: AcpKind;
  /** The binary on PATH. */
  readonly binary: string;
  /** Overrides the binary (launchd / systemd PATHs often lack nvm or Homebrew). */
  readonly binaryEnv: string;
  /** Arguments that start the Harness as an ACP agent on stdio. */
  readonly acpArgs: ReadonlyArray<string>;
  /** Give each Agent Session its own process and use a separate process for Model listing. */
  readonly processPerSession?: boolean;
  /** Extra argv after acpArgs for an Agent Session when processPerSession is enabled. */
  readonly sessionArgs?: (s: {
    permissionMode: PermissionMode;
    model: string | null;
  }) => ReadonlyArray<string>;
  /** With processPerSession, apply mode and Model through argv, restarting and resuming between Turns. */
  readonly modeOnArgv?: boolean;
  /** Configure stdio servers at process startup instead of sending them over ACP. */
  readonly mcpLaunch?: (servers: ReadonlyArray<P.McpServerStdio>) => {
    readonly args: ReadonlyArray<string>;
    readonly env: Readonly<Record<string, string>>;
  };
  /** Refuse to proceed if the agent cannot apply the requested session mode. */
  readonly requireMode?: boolean;
  /** Select this exact config option when several options have the model category. */
  readonly modelOptionId?: string;
  /** Whether this Harness can run Constellation workers. Defaults to true. */
  readonly constellations?: boolean;
  readonly constellationWorker?: boolean;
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
   * `polaris_desktop`, whose apps Polaris gates itself. Matched on how this Harness names them;
   * `injected` holds the session's MCP server names; `announced` holds only ACP update fields.
   */
  readonly preApproved?: (
    toolCall: P.ToolCallFields,
    injected: ReadonlySet<string>,
    announced?: P.ToolCallFields
  ) => boolean;
  /**
   * Gets every Polaris server behind one `polaris mcp-gateway` entry (search, describe, call)
   * instead of one entry each: agy drops tool declarations past its size budget.
   */
  readonly toolGateway?: boolean;
  /** Its own session mode ids per permission mode; a mode it lists never falls back to `MODE_IDS`. */
  readonly modeIds?: Partial<Record<PermissionMode, ReadonlyArray<string>>>;
  /** Permission modes it can't keep, with the reason a user reads; a session is refused them. */
  readonly refusedModes?: Partial<Record<PermissionMode, string>>;
}

/** The gateway's call input as agy's raw input carries it: the tools each call names. */
const GatewayCalls = Schema.Struct({
  calls: Schema.NonEmptyArray(Schema.Struct({ tool: Schema.String })),
});

const decodeGatewayCalls = Schema.decodeUnknownOption(GatewayCalls);

/** What Polaris allows itself, as for Codex: `visualize`, and computer use, which gates its apps. */
const preApprovedTarget = (name: string) => {
  const target = parseTarget(name);

  return (
    target !== null &&
    (target.server === "polaris_desktop" ||
      (/^polaris(?:_\d+)?$/.test(target.server) && target.tool === "visualize"))
  );
};

const AGY_GATEWAY = `mcp_${GATEWAY_NAME}_`;

/**
 * agy names an MCP tool `mcp_<server>_<tool>` (1.5.21). Through the gateway, `search` and
 * `describe` only read; `call` is allowed when every call in it targets a pre-approved tool.
 */
export const agyPreApproved = (
  toolCall: P.ToolCallFields,
  injected: ReadonlySet<string>
): boolean => {
  if ((toolCall.kind != null && toolCall.kind !== "other") || !injected.has(GATEWAY_NAME))
    return false;
  const name = toolCall.name ?? "";

  if (name === AGY_GATEWAY + GATEWAY_TOOLS.search || name === AGY_GATEWAY + GATEWAY_TOOLS.describe)
    return true;

  if (name !== AGY_GATEWAY + GATEWAY_TOOLS.call) return false;
  const input = decodeGatewayCalls(toolCall.rawInput);

  return Option.isSome(input) && input.value.calls.every((call) => preApprovedTarget(call.tool));
};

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
  preApproved: agyPreApproved,
  toolGateway: true,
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

/** A call on an MCP server's tool, as the agent names it. */
export interface McpTool {
  readonly server: string;
  readonly tool: string;
}

/** Cursor CLI's raw input for an MCP call (measured on 2026.12.01). */
const McpRawInput = Schema.Struct({ providerIdentifier: Schema.String, toolName: Schema.String });

const decodeMcpRawInput = Schema.decodeUnknownOption(McpRawInput);

/**
 * The MCP server and tool a call names: Cursor CLI's raw input, or its permission title
 * `<server>-<tool>: <tool>`. Null for anything else, so other Harnesses' calls stay asked.
 */
export const mcpTool = (toolCall: P.ToolCallFields): McpTool | null => {
  const raw = decodeMcpRawInput(toolCall.rawInput);

  if (Option.isSome(raw)) return { server: raw.value.providerIdentifier, tool: raw.value.toolName };
  const title = toolCall.title ?? "";
  const colon = title.lastIndexOf(": ");

  if (colon <= 0) return null;
  const tool = title.slice(colon + 2);
  const head = title.slice(0, colon);

  if (tool === "" || !head.endsWith(`-${tool}`)) return null;
  const server = head.slice(0, -tool.length - 1);

  return server === "" ? null : { server, tool };
};

/** A Constellation attachment's server: `polaris`, `polaris_1`, … (`constellation.ts`). */
const POLARIS_SERVER = /^polaris(?:_\d+)?$/;

/**
 * Cursor CLI's pre-approvals, as for Codex: a Polaris server's `visualize` and `verdict`, and
 * computer use. Only an MCP call (kind `other`) on a server this session was handed qualifies.
 */
export const cursorPreApproved = (
  toolCall: P.ToolCallFields,
  injected: ReadonlySet<string>
): boolean => {
  if (toolCall.kind != null && toolCall.kind !== "other") return false;
  const call = mcpTool(toolCall);

  if (call === null || !injected.has(call.server)) return false;

  if (call.server === BROWSER_GATEWAY) return discovery(call.tool);

  if (call.server === "polaris_desktop") return true;

  return POLARIS_SERVER.test(call.server) && (call.tool === "visualize" || call.tool === "verdict");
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
  // Every mode listed: none falls back to `MODE_IDS` (supervised would land in `ask`).
  modeIds: {
    plan: ["plan"],
    supervised: [],
    "auto-edits": ["agent"],
    auto: ["agent"],
    "full-access": ["agent"],
  },
  refusedModes: {
    supervised:
      "Cursor CLI applies edits without asking: pick auto-edits, auto, full access or plan.",
  },
  preApproved: cursorPreApproved,
};

const discovery = (tool: string) =>
  tool === GATEWAY_TOOLS.search || tool === GATEWAY_TOOLS.describe;

const decodeFxMcp = Schema.decodeUnknownOption(
  Schema.Struct({
    fx: Schema.Struct({
      toolCall: Schema.Struct({
        mcp: Schema.Struct({ server: Schema.String, tool: Schema.NonEmptyString }),
      }),
    }),
  })
);

export const fxMcp = (fields: P.ToolCallFields) =>
  Option.getOrNull(decodeFxMcp(fields._meta))?.fx.toolCall.mcp;

/** fx 0.0.18 supplies exact MCP identity on the preceding update for the same call. */
const fxPreApproved = (
  call: P.ToolCallFields,
  injected: ReadonlySet<string>,
  announced?: P.ToolCallFields
): boolean => {
  if (call.kind !== "other" || announced?.toolCallId !== call.toolCallId) return false;
  const meta = fxMcp(announced);

  if (meta === undefined) return false;
  const { server, tool } = meta;

  if (!injected.has(server) || call.name !== `mcp_${server}_${tool}`) return false;

  return (
    (server === BROWSER_GATEWAY && discovery(tool)) ||
    server === "polaris_desktop" ||
    (POLARIS_SERVER.test(server) && (tool === "visualize" || tool === "verdict"))
  );
};

const FX_MODES: Readonly<Partial<Record<PermissionMode, readonly [string]>>> = {
  supervised: ["ask"],
  auto: ["auto"],
  "full-access": ["full-access"],
};

export const FX: AcpHarness = {
  kind: "fx",
  binary: "fx",
  binaryEnv: "POLARIS_FX",
  acpArgs: ["acp"],
  configDir: (env, home) => env.FX_HOME || join(home, ".fx"),
  scratchHomeEnv: null,
  resumeArgs: (cursor) => ["--resume", cursor],
  processPerSession: true,
  modeOnArgv: true,
  modeIds: FX_MODES,
  modelOptionId: "model",
  constellations: false,
  constellationWorker: true,
  sessionArgs: ({ permissionMode, model }) => {
    const mode = FX_MODES[permissionMode]?.[0];

    if (mode === undefined) throw new Error(`Unsupported fx permission mode: ${permissionMode}`);

    return ["--permission-mode", mode, ...(model === null ? [] : ["--model", model])];
  },
  refusedModes: {
    "auto-edits": "fx has no edits-only mode: pick supervised, auto or full access.",
    plan: "fx has no read-only mode: pick supervised, auto or full access.",
  },
  preApproved: fxPreApproved,
};

export const MUSE_PROCESS_ENV = { MUSE_NO_AUTO_UPDATE: "1", MUSE_LOGIN: "0" };

export const museConfigDir: AcpHarness["configDir"] = (env, home) =>
  join(env.XDG_CONFIG_HOME || join(home, ".config"), "muse");

/** Muse takes one JSON-valued override per field, not a server object. */
export const museMcpLaunch = (servers: ReadonlyArray<P.McpServerStdio>) => {
  const args: string[] = [];

  for (const server of servers) {
    const key = `mcpServers.${server.name}`;
    args.push("-c", `${key}.command=${JSON.stringify(server.command)}`);
    args.push("-c", `${key}.args=${JSON.stringify(server.args)}`);
  }

  return { args, env: MUSE_PROCESS_ENV };
};

/** A flattened MCP name from the session's collision-checked allowlist. */
const musePreApproved = (call: P.ToolCallFields, injected: ReadonlySet<string>): boolean => {
  if (call.kind !== "other") return false;
  const parts = call.name?.split("__");

  if (parts?.length !== 3) return false;
  const [prefix, server, tool] = parts;

  return (
    prefix === "mcp" &&
    server !== undefined &&
    tool !== undefined &&
    tool !== "" &&
    !tool.startsWith("_") &&
    injected.has(server) &&
    ((server === BROWSER_GATEWAY && discovery(tool)) ||
      server === "polaris_desktop" ||
      (POLARIS_SERVER.test(server) && (tool === "visualize" || tool === "verdict")))
  );
};

export const MUSE: AcpHarness = {
  kind: "muse",
  binary: "muse",
  binaryEnv: "POLARIS_MUSE",
  acpArgs: ["acp"],
  processPerSession: true,
  sessionArgs: () => ["--trust-workspace"],
  mcpLaunch: museMcpLaunch,
  modelOptionId: "model",
  constellations: false,
  configDir: museConfigDir,
  // `muse --version` leaves the config directory untouched.
  scratchHomeEnv: null,
  resumeArgs: (cursor) => ["resume", cursor],
  requireMode: true,
  modeIds: { auto: ["onRequest"], "full-access": ["allowAll"] },
  refusedModes: {
    supervised: "Muse Code can run edits and commands without asking. Pick auto or full access.",
    "auto-edits":
      "Muse Code cannot guarantee approval before running commands. Pick auto or full access.",
    plan: "Muse Code cannot guarantee read-only access. Pick auto or full access.",
  },
  preApproved: musePreApproved,
};

export const ACP_HARNESSES: ReadonlyArray<AcpHarness> = [ANTIGRAVITY, COPILOT, CURSOR, FX, MUSE];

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
export const modeFor = (
  mode: PermissionMode,
  available: ReadonlyArray<string>,
  harness?: AcpHarness
): string | null =>
  (harness?.modeIds?.[mode] ?? MODE_IDS[mode]).find((id) => available.includes(id)) ?? null;
