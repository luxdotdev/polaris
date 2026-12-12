import { availableMemoryTools, type LiveMemoryBinding } from "./memory.ts";
import { inspectionTools } from "../inspection/catalog.ts";
import { settingsTool } from "./settings.ts";
import { CommandId, Revision, TaskId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { McpBinding, sessionBinding } from "../binding.ts";
import { leadTools } from "./lead.ts";
import { getDefaults } from "../../constellation/defaults.ts";
import { workerTools } from "./worker.ts";
import { inspectorTools } from "./inspector.ts";
import { navigatorHooksFor, navigatorTools } from "./navigator.ts";
import { leadLogbookTools, workerLogbookTools } from "./logbook.ts";
import { resolvers } from "./resolve.ts";
import { CallCommandId, idempotency, type Idempotency } from "./idempotency.ts";
import { notifyTool, readWorkerTool, waitForCommandTool } from "./session.ts";
import { historyTools } from "./history.ts";
import { memoryVisualizations, visualizeTool } from "./visualize.ts";
import type { VisualizationLog } from "../tokens.ts";
import { unavailableSessions, type SessionTools } from "../sessions/index.ts";
import { docsTool } from "./docs.ts";
import { dataTools } from "./data.ts";
import { profileTool } from "./profile.ts";
import { traceTools } from "./traces.ts";
import { requestTools } from "./requests.ts";
import { exposureTool } from "../../exposure/tool.ts";
import { requestSecretTool } from "./secret.ts";
import { vulnerabilityTools } from "./vulnerabilities.ts";
import { LEAD_DISMISS_TOOL, leadDismissTool, withRefusalView } from "./vulnerabilityDismiss.ts";
import { usageSnapshotTools } from "./usageSnapshot.ts";
import { subagentTool } from "./subagent.ts";
import { SCHEDULE_TOOL_NAMES, scheduleTools, scheduleToolsWithheld } from "./schedules.ts";
import {
  toolFactory,
  rejection,
  errorResult,
  type BoundTool,
  type ConstellationCommands,
  type LeadStarted,
  type McpToolResult,
  type StartTarget,
  latestAttemptsOnly,
  READ_ONLY,
} from "./shared.ts";

export { errorResult } from "./shared.ts";

export type { BoundTool, ConstellationCommands, LeadStarted, McpToolResult } from "./shared.ts";

export type { VisualizationLog } from "../tokens.ts";

export { unavailableCommands } from "./unavailable.ts";

export {
  attachNavigatorHooks,
  type NavigatorHookContext,
  type NavigatorHooks,
} from "./navigator.ts";

const LEAD_STATUS =
  "Read the graph as a tree by group and parent, with Claims, questions and ready Tasks. Narrow it with task (that Task and its children), openOnly (hide done and canceled Tasks) or since (what changed after a graph revision, then where things stand). json adds `tasks`, one entry per shown Task with its state, revision and latest Attempt (its revision for review, Claim head, branch, checks and notDone, Inspection verdict), and proposals; graph: true also adds the graph with each Task's latest Attempt and the one it follows. Private Worker text may be withheld. Text is capped near 16,000 characters; a cut says how to narrow. Do not poll; updates arrive as Lead Turns.";

const WORKER_STATUS =
  "Read your Constellation's graph: Tasks, their states, Claims and questions, and what you depend on. Narrow it with task (a Task and its children), openOnly or since (what changed after a graph revision). json adds `tasks` per Task. Private Worker text may be withheld. Text is capped near 16,000 characters. Its Next line is your own next step. Do not poll; acceptance, answers and messages arrive as Turns.";

/** Each Daemon's commands keep their own recent implicit ids. */
const idsByCommands = new WeakMap<ConstellationCommands, Idempotency>();

const idsFor = (commands: ConstellationCommands) => {
  const known = idsByCommands.get(commands);

  if (known !== undefined) return known;
  const ids = idempotency();
  idsByCommands.set(commands, ids);

  return ids;
};

const sessionsByCommands = new WeakMap<ConstellationCommands, SessionTools>();

/** The session tools that serve catalogs over these commands; `mcpHttp` registers the Daemon's. */
export const attachSessionTools = (commands: ConstellationCommands, sessions: SessionTools) => {
  sessionsByCommands.set(commands, sessions);
};

const visualizationsByCommands = new WeakMap<ConstellationCommands, VisualizationLog>();

/** Where `visualize` records the ids it returns; `mcpHttp` attaches the Daemon's durable log. */
export const attachVisualizations = (commands: ConstellationCommands, log: VisualizationLog) => {
  visualizationsByCommands.set(commands, log);
};

const visualizationsFor = (commands: ConstellationCommands) => {
  const known = visualizationsByCommands.get(commands);

  if (known !== undefined) return known;
  const log = memoryVisualizations();
  visualizationsByCommands.set(commands, log);

  return log;
};

export interface CatalogOptions {
  /** False when the Visuals setting was `off` as the session opened: no `visualize`. */
  readonly visualize?: boolean;
  /** Offer the Lead definitions to a Plain session whose Harness caches its first HTTP listing. */
  readonly preloadLead?: boolean;
  readonly liveMemoryBinding?: LiveMemoryBinding;
}

const startFirst = () =>
  errorResult(
    rejection(
      "E-START-FIRST",
      "Start a Constellation first",
      "Call plan with start { name } and operations []. To lead it yourself, set start.settings.navigator to false."
    )
  );

const plainPlanResult = (result: McpToolResult) =>
  result.structuredContent?.graph === null &&
  result.structuredContent.revision === 0 &&
  result.structuredContent.findings?.some((finding) => finding.code === "E-NOT-FOUND")
    ? startFirst()
    : result;

const plainLeadTools = (
  tools: ReadonlyArray<BoundTool>,
  preload: boolean
): ReadonlyArray<BoundTool> =>
  tools.flatMap((tool): ReadonlyArray<BoundTool> => {
    if (tool.name === "plan")
      return [{ ...tool, call: (...args) => tool.call(...args).then(plainPlanResult) }];

    if (!preload) return [];

    return [
      {
        ...tool,
        description: `Available after a plan start that makes you Lead. ${tool.description}`,
        // The Lead's Vulnerability tool refuses with its view, as it does once bound (ADR 0123).
        call: () =>
          Promise.resolve(
            tool.name === LEAD_DISMISS_TOOL ? withRefusalView(startFirst()) : startFirst()
          ),
      },
    ];
  });

/** A closed Lead binding starts its `next` Constellation; any other starts its own id. */
/** Where `plan` starts: a Lead's next id and Workspace come from the graph it led. */
const startTarget = (
  binding: McpBinding,
  commands: ConstellationCommands,
  started?: LeadStarted
): StartTarget => {
  const next = McpBinding.isAnyOf(["Lead"])(binding) ? binding.next : undefined;
  const constellationId = next ?? binding.constellationId;

  const workspaceId = McpBinding.isAnyOf(["Plain", "Navigator"])(binding)
    ? Effect.succeed(binding.workspaceId)
    : commands
        .status(sessionBinding(binding), binding.constellationId, true, { metadataOnly: true })
        .pipe(
          Effect.map((result) => result.constellation?.workspaceId),
          Effect.flatMap((id) =>
            id === undefined
              ? Effect.fail(
                  rejection(
                    "E-LEAD",
                    "This session's Workspace is unknown",
                    "Pass start.workspaceId."
                  )
                )
              : Effect.succeed(id)
          )
        );

  return {
    constellationId,
    workspaceId,
    defaults: commands.defaults ?? getDefaults,
    started: started === undefined ? Effect.void : started(binding.sessionId, constellationId),
  };
};

/** E reauthorizes the authenticated session under the store lock on every command. */
export const constellationTools = (
  binding: McpBinding,
  commands: ConstellationCommands,
  started?: LeadStarted,
  options: CatalogOptions = {}
): ReadonlyArray<BoundTool> => {
  const caller = sessionBinding(binding);

  // An Inspector gets its verdict tool and nothing that reads a session, a graph or a transcript.
  if (McpBinding.isAnyOf(["Inspector"])(binding))
    return inspectorTools(binding, commands, idsFor(commands));

  const define = toolFactory(() => commands.status(caller, binding.constellationId, true), {
    sessionId: binding.sessionId,
    ids: idsFor(commands),
  });

  const submit = (command: Parameters<ConstellationCommands["command"]>[2]) =>
    Effect.gen(function* () {
      const id = yield* CallCommandId;

      return yield* commands.command(caller, id ?? CommandId.make(crypto.randomUUID()), command);
    });

  const status = define(
    "status",
    McpBinding.isAnyOf(["Worker"])(binding) ? WORKER_STATUS : LEAD_STATUS,
    Schema.Struct({
      json: Schema.optionalKey(Schema.Boolean),
      graph: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "With json, also the graph and projections (large; narrow first).",
        })
      ),
      task: Schema.optionalKey(TaskId),
      openOnly: Schema.optionalKey(Schema.Boolean),
      since: Schema.optionalKey(Revision),
    }),
    ({ json, graph: _graph, ...view }) =>
      commands
        .status(caller, binding.constellationId, json ?? false, view)
        .pipe(Effect.map(latestAttemptsOnly)),
    {
      json: (input) => (input.json !== true ? "none" : input.graph === true ? "graph" : "tasks"),
      annotations: READ_ONLY,
    }
  );

  /** The worker's own Attempt, as the graph it may read holds it. */
  const ownAttempt = (bound: Extract<McpBinding, { _tag: "Worker" }>) =>
    commands.status(caller, binding.constellationId, true, { metadataOnly: true }).pipe(
      Effect.flatMap((result) => {
        const attempt = result.constellation?.attempts.find((a) => a.id === bound.attemptId);

        return attempt === undefined
          ? Effect.fail(
              rejection(
                "E-ATTEMPT-UNKNOWN",
                `Attempt ${bound.attemptId} is not in this Constellation`,
                "Read status; a new Attempt brings its own tools."
              )
            )
          : Effect.succeed(attempt);
      })
    );

  const sessions = sessionsByCommands.get(commands) ?? unavailableSessions;
  const wait = waitForCommandTool(binding.sessionId, sessions);

  const lead = (): ReadonlyArray<BoundTool> => {
    const resolve = resolvers(binding, commands);

    return [
      ...leadTools(
        binding,
        define,
        submit,
        resolve,
        status,
        startTarget(binding, commands, started),
        leadLogbookTools(binding, commands, define, submit),
        commands.leadDismissals
      ),
      readWorkerTool(binding, commands, resolve, sessions),
      ...usageSnapshotTools(commands),
      leadDismissTool({ sessionId: binding.sessionId, ids: idsFor(commands) }, sessions),
    ];
  };

  const catalog = McpBinding.match(binding, {
    Plain: (bound) =>
      bound.sessionToolsOnly === true ? [] : plainLeadTools(lead(), options.preloadLead === true),
    Lead: lead,
    Navigator: (bound) =>
      navigatorTools(
        bound,
        define,
        { binding: bound, submit, attempt: resolvers(binding, commands).attempt },
        status,
        navigatorHooksFor(commands)
      ),
    Inspector: (bound) => inspectorTools(bound, commands, idsFor(commands)),
    Worker: (bound) => [
      ...workerTools(
        bound,
        define,
        submit,
        status,
        workerLogbookTools(
          binding,
          commands,
          define,
          submit,
          Effect.map(ownAttempt(bound), (a) => a.taskId)
        ),
        {
          attempt: ownAttempt(bound),
          draft: commands.claimDraft,
          caller,
          questions: commands
            .status(caller, binding.constellationId, true, { metadataOnly: true })
            .pipe(Effect.map((result) => result.constellation?.openQuestions ?? [])),
        }
      ),
      ...usageSnapshotTools(commands),
    ],
  });

  return [
    ...catalog,
    docsTool(),
    wait,
    notifyTool(binding.sessionId, sessions, idsFor(commands)),
    requestSecretTool(binding.sessionId, sessions, idsFor(commands)),
    ...historyTools(binding.sessionId, sessions, idsFor(commands)),
    ...("polarisSubagent" in binding
      ? []
      : [subagentTool({ sessionId: binding.sessionId, ids: idsFor(commands) }, sessions.subagent)]),
    // Each group loads only where its service runs; the Daemon attaches them before serving.
    ...(sessions.data === undefined ? [] : dataTools(binding.sessionId, sessions)),
    settingsTool(binding.sessionId, sessions),
    ...(sessions.schedules === undefined
      ? []
      : scheduleTools({ sessionId: binding.sessionId, ids: idsFor(commands) }, sessions.schedules)),
    ...(sessions.traces === undefined ? [] : traceTools(binding.sessionId, sessions)),
    ...requestTools(binding.sessionId, sessions, idsFor(commands)),
    ...(sessions.exposure === undefined ? [] : [exposureTool(binding.sessionId, sessions)]),
    ...(sessions.profiles === undefined
      ? []
      : [profileTool(binding.sessionId, sessions, idsFor(commands))]),
    ...vulnerabilityTools({ sessionId: binding.sessionId, ids: idsFor(commands) }, sessions),
    ...(options.visualize === false || McpBinding.isAnyOf(["Navigator"])(binding)
      ? []
      : [visualizeTool(binding.sessionId, visualizationsFor(commands))]),
  ];
};

/** Catalogs are read afresh so inspection tools exist only while Developer Mode is on. */
export const availableConstellationTools = async (
  ...args: Parameters<typeof constellationTools>
): Promise<ReadonlyArray<BoundTool>> => [
  ...(await withoutWithheldSchedules(constellationTools(...args), args[1], args[0].sessionId)),
  ...(await inspectionTools(args[1], args[0].sessionId)),
  ...(await availableMemoryTools(args[1], args[0], args[3]?.liveMemoryBinding)),
];

const SCHEDULE_NAMES: ReadonlyArray<string> = SCHEDULE_TOOL_NAMES;

/** A pair's worker of running paired Sweeps schedules nothing, so its catalog leaves them out. */
const withoutWithheldSchedules = async (
  tools: ReadonlyArray<BoundTool>,
  commands: ConstellationCommands,
  sessionId: McpBinding["sessionId"]
) => {
  const schedules = sessionsByCommands.get(commands)?.schedules;

  if (schedules === undefined || (await scheduleToolsWithheld(schedules, sessionId)) === null)
    return tools;

  return tools.filter((tool) => !SCHEDULE_NAMES.includes(tool.name));
};

/**
 * The refusal for a call on a tool this session's catalog withholds, such as `schedule` in a paired
 * Sweep; null when `name` isn't withheld, so the caller answers it as missing.
 */
export const withheldToolResult = async (
  commands: ConstellationCommands,
  sessionId: McpBinding["sessionId"],
  name: string
): Promise<McpToolResult | null> => {
  const schedules = sessionsByCommands.get(commands)?.schedules;

  if (schedules === undefined || !SCHEDULE_NAMES.includes(name)) return null;
  const refused = await scheduleToolsWithheld(schedules, sessionId);

  return refused === null ? null : errorResult(refused);
};
