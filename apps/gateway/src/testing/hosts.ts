/** What a fake Host answers unless a test says otherwise. */
import { REMOTE_MORE_WORK, RemoteHostSummary, RemoteToolResult } from "@polaris/protocol";
import { Effect } from "effect";
import type { HostHandlers } from "./host.ts";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const SESSION = {
  name: "a1b2c3d4",
  title: "Fix the login redirect",
  workspace: "polaris",
  harness: "claude",
  state: "working",
  yours: true,
  since: minutesAgo(12),
} as const;

const summaryFields = {
  version: "0.9.2",
  tools: ["delegate", "session"],
  capabilities: [REMOTE_MORE_WORK],
  grant: ["read", "start", "turn"],
  workspaces: [{ name: "polaris" }, { name: "site" }],
  workspacesOmitted: 0,
  harnesses: [{ kind: "claude", isDefault: true, models: ["opus", "sonnet"] }],
  sessions: [SESSION],
  sessionsOmitted: 0,
} as const;

export const SUMMARY = new RemoteHostSummary(summaryFields);

/** A Host from before `REMOTE_MORE_WORK`: its `session` takes `reply`, its `delegate` doesn't take `session`. */
export const LEGACY_SUMMARY = new RemoteHostSummary({
  version: "0.13.1",
  tools: SUMMARY.tools,
  grant: SUMMARY.grant,
  workspaces: SUMMARY.workspaces,
  workspacesOmitted: 0,
  harnesses: SUMMARY.harnesses,
  sessions: SUMMARY.sessions,
  sessionsOmitted: 0,
});

/** Answers every call as `delegate` starting `SESSION` would. */
export const startedSession = (tool: string) =>
  new RemoteToolResult({
    text: `Started ${SESSION.name} on the host (${tool}). It is working.\nNext: session {session: "${SESSION.name}", wait: 45}.`,
    isError: false,
    findings: [],
    session: SESSION,
    pending: false,
  });

export const defaultHandlers: HostHandlers = {
  // Timed from the call: a slow start must not age the session past "12 min".
  summary: () =>
    Effect.sync(
      () =>
        new RemoteHostSummary({
          ...summaryFields,
          sessions: [{ ...SESSION, since: minutesAgo(12) }],
        })
    ),
  call: (_token, tool) => Effect.succeed(startedSession(tool)),
};
