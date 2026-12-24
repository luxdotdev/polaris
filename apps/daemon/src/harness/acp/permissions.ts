/**
 * `session/request_permission` as Needs You: which requests Polaris answers by
 * the session's permission mode, how a request reads as an approval, and which
 * of the agent's options a decision picks.
 */
import { isDeepStrictEqual } from "node:util";
import {
  ApprovalDecision,
  type ApprovalKind,
  CommandNote,
  type PermissionMode,
} from "@polaris/protocol";
import { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { GATEWAY_NAME } from "../../cli/mcpGateway/file.ts";
import {
  type CommandFields,
  commandNotes,
  directory,
  flag,
  harmless,
  notedDetail,
  only,
  sessionDirectories,
} from "../commandNotes.ts";
import {
  type AgyGatewayCall,
  agyGatewayCalls,
  agyPreApproved,
  agyPreApprovedTarget,
  isAgyMcpCall,
  mayBeAgyGateway,
} from "./agyMcp.ts";
import { browserPermission } from "./browserCall.ts";
import type { AcpHarness } from "./harnesses.ts";
import * as P from "./protocol.ts";

/** Tool kinds each permission mode lets through without asking. */
const AUTO_ALLOWED: Record<PermissionMode, ReadonlySet<P.ToolKind>> = {
  plan: new Set(["read", "search", "think"]),
  supervised: new Set(["read", "search", "think"]),
  "auto-edits": new Set(["read", "search", "think", "edit", "move"]),
  auto: new Set(["read", "search", "think", "edit", "move", "execute", "fetch"]),
  "full-access": new Set([
    "read",
    "edit",
    "delete",
    "move",
    "search",
    "execute",
    "think",
    "fetch",
    "switch_mode",
    "other",
  ]),
};

/** Whether Polaris allows this tool call itself instead of asking. */
export const autoAllowed = (mode: PermissionMode, kind: P.ToolKind | null | undefined): boolean =>
  mode === "full-access" || (kind != null && AUTO_ALLOWED[mode].has(kind));

export const approvalKind = (kind: P.ToolKind | null | undefined): ApprovalKind => {
  if (kind === "execute") return "command";

  return kind === "edit" || kind === "delete" || kind === "move" ? "file-change" : "tool";
};

const MAX_DETAIL = 2_000;

/** One line for the approval, and what it would do. */
export interface ApprovalText {
  readonly title: string;
  readonly detail: string | null;
  readonly commandText?: string;
  /** The detail is the tool's whole input: not only its paths, and not cut. */
  readonly textWhole?: boolean;
}

/** The least each batched call shows, however many there are. */
const MIN_CALL_DETAIL = 200;

const cut = (raw: string, limit: number) => (raw.length > limit ? `${raw.slice(0, limit)}…` : raw);

const inputDetail = (
  input: P.ToolCallFields["rawInput"]
): Pick<ApprovalText, "detail" | "textWhole"> => {
  if (input === undefined || input === null) return { detail: null, textWhole: false };
  const whole = JSON.stringify(input) ?? "";

  return { detail: cut(whole, MAX_DETAIL), textWhole: whole.length <= MAX_DETAIL };
};

/** The longest cut that fits every input in `total`: what the short ones leave goes to the rest. */
const fairShare = (lengths: ReadonlyArray<number>, total: number) => {
  let left = total;
  let waiting = lengths.length;

  for (const length of [...lengths].sort((a, b) => a - b)) {
    if (length * waiting > left) return Math.floor(left / waiting);
    left -= length;
    waiting -= 1;
  }

  return total;
};

/** Each call's own input, so a padded one can't push the others out of the approval (V-510). */
const batchDetail = (calls: ReadonlyArray<AgyGatewayCall>) => {
  const whole = JSON.stringify(calls.map(({ name, input }) => ({ tool: name, arguments: input })));

  if (whole.length <= MAX_DETAIL) return { detail: whole, cutTools: new Set<string>() };

  const inputs = calls.map(({ name, input }) => ({ name, raw: JSON.stringify(input) }));

  const share = Math.max(
    MIN_CALL_DETAIL,
    fairShare(
      inputs.map(({ raw }) => raw.length),
      MAX_DETAIL
    )
  );

  const isCut = ({ raw }: { readonly raw: string }) => raw.length > share;

  const lines = inputs.map((call) =>
    isCut(call)
      ? `${call.name} (${call.raw.length - share} more characters not shown): ${cut(call.raw, share)}`
      : `${call.name}: ${call.raw}`
  );

  return {
    detail: lines.join("\n"),
    cutTools: new Set(inputs.flatMap((call) => (isCut(call) ? [call.name] : []))),
  };
};

export const describe = (toolCall: P.ToolCallFields): ApprovalText => {
  const title = toolCall.title || toolCall.name || "Use a tool";
  const paths = (toolCall.content ?? []).flatMap((c) => (c.type === "diff" ? [c.path] : []));
  const locations = (toolCall.locations ?? []).map((l) => l.path);
  const shell = P.shellCommand(toolCall);

  if (shell !== null && shell !== title) return { title, detail: shell };

  if (paths.length > 0 || locations.length > 0)
    return { title, detail: [...new Set([...paths, ...locations])].join("\n") };

  return { title, ...inputDetail(toolCall.rawInput) };
};

/**
 * The fields shell tools use across ACP agents: fx's (`action`, `profile`, `runner`…), agy 1.6.3's
 * (`CommandLine`, `Cwd`…) and the common spellings. Cursor sends only `command`.
 */
const commandFields = (directories: ReadonlyArray<string>): CommandFields =>
  new Map([
    ...["dangerouslyDisableSandbox", "BypassSandbox"].map(
      (key) => [key, flag(CommandNote.sandboxOff)] as const
    ),
    ...["run_in_background", "is_background", "background"].map(
      (key) => [key, flag(CommandNote.background)] as const
    ),
    ...["cwd", "Cwd", "workdir"].map((key) => [key, directory(directories)] as const),
    ["action", only("run")],
    ["profile", only("user")],
    ["runner", only("local")],
    ...[
      "command",
      "CommandLine",
      "description",
      "toolSummary",
      "timeout",
      "timeout_ms",
      "yield_time_ms",
      "WaitMsBeforeAsync",
    ].map((key) => [key, harmless] as const),
  ]);

/** A preview whose detail says when it isn't the whole input. */
const noted = ({ title, detail, textWhole }: ApprovalText): ApprovalText => ({
  title,
  ...notedDetail(textWhole === true ? [] : [CommandNote.notShown], detail),
});

/** What the request or the call's announcement asks for, and whether they name two commands. */
const askedNotes = (
  asked: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  directories: ReadonlyArray<string>
) => {
  const calls = [asked, ...(announced === undefined ? [] : [announced])];
  const fields = commandFields(directories);

  const notes = calls.flatMap(({ rawInput }) =>
    rawInput === undefined || rawInput === null ? [] : commandNotes(rawInput, fields)
  );

  const commands = calls.flatMap((call) => P.shellCommand(call) ?? []);

  return [...new Set([...notes, ...(new Set(commands).size > 1 ? [CommandNote.notShown] : [])])];
};

/** A command's preview, noting what its text leaves out of the request and its announcement. */
const describeCommand = (
  toolCall: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  directories: ReadonlyArray<string>
): ApprovalText => {
  const input = toolCall.rawInput ?? announced?.rawInput ?? null;
  const preview = describe(toolCall);

  if (input === null) return noted({ ...preview, textWhole: true });
  const notes = askedNotes(toolCall, announced, directories);
  const { title, detail } = preview;

  // With no `command`, the detail is the input itself, unless it was cut or names only paths, or
  // the announcement held something else.
  if (P.shellCommand({ ...toolCall, rawInput: input }) === null) {
    const access = notes.filter((note) => note !== CommandNote.notShown);
    const same = isDeepStrictEqual(announced?.rawInput ?? input, input);
    const whole = same && preview.textWhole === true;
    const left = whole ? access : [...access, CommandNote.notShown];

    return { title, ...notedDetail(left, detail) };
  }

  const commandText = P.shellCommand(toolCall, true);

  const text = { title, ...notedDetail(notes, detail) };

  return commandText === null ? text : { ...text, commandText };
};

const selected = (option: P.PermissionOption | undefined): P.PermissionResponse =>
  option === undefined
    ? { outcome: { outcome: "cancelled" } }
    : { outcome: { outcome: "selected", optionId: option.optionId } };

const byKind = (
  options: ReadonlyArray<P.PermissionOption>,
  ...kinds: Array<P.PermissionOption["kind"]>
) => {
  for (const kind of kinds) {
    const found = options.find((option) => option.kind === kind);

    if (found !== undefined) return found;
  }

  return undefined;
};

/**
 * Allows once, the way Polaris answers requests its permission mode lets through; null when the
 * agent offers no once-only allow, so the request is asked instead of allowed for good.
 */
export const allowOnce = (
  options: ReadonlyArray<P.PermissionOption>
): P.PermissionResponse | null => {
  const once = byKind(options, "allow_once");

  return once === undefined ? null : selected(once);
};

/** The agent's option a decision picks; `cancelled` when it offered none that fits. */
export const permissionResponse = (
  options: ReadonlyArray<P.PermissionOption>,
  decision: ApprovalDecision,
  gateway = false
): P.PermissionResponse => {
  const choice = ApprovalDecision.match(decision, {
    Allow: ({ remember }) =>
      remember ? byKind(options, "allow_always", "allow_once") : byKind(options, "allow_once"),
    Deny: () => byKind(options, "reject_once", "reject_always"),
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: () => byKind(options, "reject_once", "reject_always"),
    Answer: ({ text }) => {
      const wanted = text.trim().toLowerCase();

      return options.find(
        (option) => option.name.toLowerCase() === wanted || option.optionId === text.trim()
      );
    },
  });

  // Even an Answer naming a permanent option must not grant or deny the entire gateway.
  if (gateway && choice?.kind === "allow_always") return selected(byKind(options, "allow_once"));

  if (gateway && choice?.kind === "reject_always") return selected(byKind(options, "reject_once"));

  return selected(choice);
};

/** The answer the Harness receives, including a rejected option picked by name. */
export const permissionDeclined = (
  options: ReadonlyArray<P.PermissionOption>,
  { outcome }: P.PermissionResponse
) =>
  outcome.outcome === "cancelled" ||
  options.some(
    (option) =>
      option.optionId === outcome.optionId &&
      (option.kind === "reject_once" || option.kind === "reject_always")
  );

interface GatewayRequest {
  readonly gateway: boolean;
  /** The inner tools it needs approval for; null when they can't be told, so nothing is remembered. */
  readonly tools: ReadonlyArray<{ readonly name: string }> | null;
  /** Tools whose input the approval cut in a batch: an Allow for them is never remembered. */
  readonly cutTools?: ReadonlySet<string>;
  /** What the approval shows instead of the wrapper. */
  readonly shown: ApprovalText | null;
}

/** agy's gateway runs several Polaris tools under one request, so each is named and remembered. */
const agyGatewayRequest = (
  toolCall: P.ToolCallFields,
  injected: ReadonlySet<string>
): GatewayRequest => {
  if (!injected.has(GATEWAY_NAME) || !mayBeAgyGateway(toolCall))
    return { gateway: false, tools: null, shown: null };
  const calls = agyGatewayCalls(toolCall);

  if (calls === null) return { gateway: true, tools: null, shown: null };

  const title = [...new Set(calls.map((call) => call.name))].join(", ");
  const tools = calls.filter((call) => !agyPreApprovedTarget(call.target));

  if (calls.length === 1)
    return { gateway: true, tools, shown: { title, ...inputDetail(calls[0].input) } };
  const { detail, cutTools } = batchDetail(calls);

  return {
    gateway: true,
    tools,
    cutTools,
    shown: { title, detail, textWhole: cutTools.size === 0 },
  };
};

const gatewayRequest = (
  harness: AcpHarness,
  toolCall: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  injected: ReadonlySet<string>
): GatewayRequest => {
  if (harness.kind === "antigravity") return agyGatewayRequest(toolCall, injected);
  const { gateway, identity } = browserPermission(harness.kind, toolCall, announced, injected);

  return {
    gateway,
    tools: identity === null ? null : [identity],
    shown: identity === null ? null : { title: identity.name, ...inputDetail(identity.input) },
  };
};

export interface AskingSession {
  /** The MCP servers Polaris handed the session. */
  readonly injected: ReadonlySet<string>;
  readonly approvals: BrowserApprovals;
  /** Its own directory, in each spelling the agent may report. */
  readonly directories: ReadonlyArray<string>;
}

/** What a session in `cwd` starts with: nothing remembered. */
export const approvalsIn = (cwd: string): Omit<AskingSession, "injected"> => ({
  approvals: new BrowserApprovals(),
  directories: sessionDirectories(cwd),
});

/** Resolve once, from the original request and the same call's announcement, before asking. */
export const permissionPolicy = (
  harness: AcpHarness,
  mode: PermissionMode,
  params: P.RequestPermissionParams,
  announced: P.ToolCallFields | undefined,
  { injected, approvals, directories }: AskingSession
) => {
  const { toolCall, options } = params;
  const request = gatewayRequest(harness, toolCall, announced, injected);
  const { gateway, tools, cutTools, shown } = request;

  // agy says an MCP call is a command, which auto would let through (ENG-1378).
  const kind = harness.kind === "antigravity" && isAgyMcpCall(toolCall) ? "other" : toolCall.kind;

  const preApproved = () =>
    harness.kind === "antigravity"
      ? agyPreApproved(toolCall, injected)
      : harness.preApproved?.(toolCall, injected, announced) === true;

  const remembered = () =>
    tools !== null && tools.length > 0 && tools.every((tool) => approvals.has(tool));

  const automatic = gateway
    ? mode === "full-access" || remembered() || (harness.kind === "antigravity" && preApproved())
    : autoAllowed(mode, kind) || preApproved();

  /** Records a remembered Allow for each inner tool; the Harness itself is only told once. */
  const once = (decision: ApprovalDecision) => {
    const known = allowOnce(options) === null ? null : tools;

    for (const tool of known ?? [])
      if (cutTools?.has(tool.name) !== true) approvals.once(tool, decision);

    return approvals.once(null, decision);
  };

  return {
    once: automatic ? allowOnce(options) : null,
    describe: (): ApprovalText & { readonly kind: ApprovalKind } => {
      const asked = approvalKind(kind);

      if (asked !== "command") return { kind: asked, ...(shown ?? describe(toolCall)) };

      // An inner tool's input can also have a `command`; the gateway is not a shell call.
      return {
        kind: asked,
        ...(gateway
          ? noted(shown ?? describe(toolCall))
          : describeCommand(toolCall, announced, directories)),
      };
    },
    resolve: (decision: ApprovalDecision) =>
      permissionResponse(options, gateway ? once(decision) : decision, gateway),
  };
};
