import {
  AttemptId,
  ConstellationId,
  ConstellationResult,
  SessionId,
  type ConstellationCommand,
} from "@polaris/protocol";
import { Effect } from "effect";
import { McpBinding, type SessionBinding } from "./binding.ts";
import { unavailableCommands, type ConstellationCommands } from "./tools.ts";
import { unavailableSessions, type SessionTools } from "./sessions/index.ts";
import type { DataSessionTools } from "./sessions/data.ts";
import type { TraceSessionTools } from "./tools/traces.ts";
import type { ProfileSessionTools } from "./tools/profile.ts";
import type { ExposureSessionTools } from "../exposure/agent.ts";
import type { ScheduleSessionTools } from "./tools/schedules.ts";

/** The tools a Daemon running Data, Schedules, Traces, Profiles and Exposure adds, in catalog order. */
export const SERVICE_TOOL_NAMES = [
  "data_sources",
  "describe",
  "query",
  "execute",
  "schedules",
  "schedule",
  "traces",
  "trace",
  "span",
  "trace_stats",
  "trace_errors",
  "trace_capture",
  "trace_compare",
  "turn_compare",
  "exposure",
  "profile",
];

/** Session tools where every optional service exists, for tests of a catalog's names and schemas. */
export const everyServiceSessions = (): SessionTools => ({
  ...unavailableSessions,
  // SAFETY: only names and schemas are read; no call reaches these empty services.
  data: {} as DataSessionTools,
  // SAFETY: as above.
  traces: {} as TraceSessionTools,
  // SAFETY: as above.
  profiles: {} as ProfileSessionTools,
  // SAFETY: as above.
  exposure: {} as ExposureSessionTools,
  // SAFETY: as above.
  schedules: {} as ScheduleSessionTools,
});

export const workerBinding = McpBinding.cases.Worker.make({
  sessionId: SessionId.make("worker-1"),
  constellationId: ConstellationId.make("c1"),
  attemptId: AttemptId.make("attempt-1"),
});

export const leadBinding = McpBinding.cases.Lead.make({
  sessionId: SessionId.make("lead-1"),
  constellationId: ConstellationId.make("c1"),
});

/**
 * The tools each role sees, in order, where no Data, Traces, Profiles or Exposure service runs:
 * every transport must list exactly these.
 */
export const WORKER_TOOL_NAMES = [
  "block",
  "progress",
  "waiting_on",
  "ask",
  "claim",
  "propose",
  "message",
  "logbook_read",
  "logbook_note",
  "status",
  "docs",
  "wait_for_command",
  "notify",
  "request_secret",
  "sessions",
  "session_control",
  "search_history",
  "read_history",
  "origins",
  "subagent",
  "settings",
  "send_request",
  "sweep_start",
  "vulnerability_record",
  "sweep_finish",
  "vulnerabilities",
  "visualize",
];

export const LEAD_TOOL_NAMES = [
  "plan",
  "dispatch",
  "review",
  "answer",
  "ask",
  "message",
  "amend_attempt",
  "loop",
  "retarget",
  "logbook_read",
  "logbook_note",
  "status",
  "set_state",
  "read_worker",
  "vulnerability_dismiss",
  "docs",
  "wait_for_command",
  "notify",
  "request_secret",
  "sessions",
  "session_control",
  "search_history",
  "read_history",
  "origins",
  "subagent",
  "settings",
  "send_request",
  "sweep_start",
  "vulnerability_record",
  "sweep_finish",
  "vulnerabilities",
  "visualize",
];

/** A Plain session's tools: plan, then the tools every session has; the rest come with its start. */
export const PLAIN_TOOL_NAMES = ["plan", ...LEAD_TOOL_NAMES.slice(LEAD_TOOL_NAMES.indexOf("docs"))];

export const fakeCommands = () => {
  const calls: Array<{ binding: SessionBinding; command: ConstellationCommand; id: string }> = [];
  const references: Array<string> = [];

  const result = new ConstellationResult({
    summary: "Recorded.",
    next: "Review the Claim.",
    revision: 7,
    sequence: null,
  });

  const commands: ConstellationCommands = {
    command: (binding, id, command) =>
      Effect.sync(() => {
        calls.push({ binding, command, id });

        return result;
      }),
    status: () => Effect.succeed(result),
    resolve: (_binding, _id, kind, name) =>
      Effect.sync(() => {
        references.push(`${kind}:${name}`);

        return `${kind}-${name}`;
      }),
    logbook: unavailableCommands.logbook,
  };

  return { commands, calls, references };
};
