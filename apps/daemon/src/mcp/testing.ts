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

export const workerBinding = McpBinding.cases.Worker.make({
  sessionId: SessionId.make("worker-1"),
  constellationId: ConstellationId.make("c1"),
  attemptId: AttemptId.make("attempt-1"),
});

export const leadBinding = McpBinding.cases.Lead.make({
  sessionId: SessionId.make("lead-1"),
  constellationId: ConstellationId.make("c1"),
});

/** The tools each role sees, in order: every transport must list exactly these. */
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
  "search_history",
  "read_history",
  "origins",
  "data_sources",
  "describe",
  "query",
  "execute",
  "settings",
  "traces",
  "trace",
  "span",
  "trace_stats",
  "trace_errors",
  "trace_capture",
  "trace_compare",
  "compare",
  "send_request",
  "exposure",
  "profile",
  "sweep_start",
  "vulnerability_record",
  "vulnerability_update",
  "sweep_finish",
  "vulnerabilities",
  "vulnerabilities_import",
  "visualize",
];

export const LEAD_TOOL_NAMES = [
  "plan",
  "dispatch",
  "review",
  "answer",
  "message",
  "loop",
  "retarget",
  "logbook_read",
  "logbook_note",
  "status",
  "set_state",
  "read_worker",
  "docs",
  "wait_for_command",
  "notify",
  "request_secret",
  "sessions",
  "search_history",
  "read_history",
  "origins",
  "data_sources",
  "describe",
  "query",
  "execute",
  "settings",
  "traces",
  "trace",
  "span",
  "trace_stats",
  "trace_errors",
  "trace_capture",
  "trace_compare",
  "compare",
  "send_request",
  "exposure",
  "profile",
  "sweep_start",
  "vulnerability_record",
  "vulnerability_update",
  "sweep_finish",
  "vulnerabilities",
  "vulnerabilities_import",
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
