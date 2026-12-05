/** What a fake Host answers unless a test says otherwise. */
import { RemoteHostSummary, RemoteToolResult } from "@polaris/protocol";
import { Effect } from "effect";
import type { HostHandlers } from "./host.ts";

export const SESSION = {
  name: "a1b2c3d4",
  title: "Fix the login redirect",
  workspace: "polaris",
  harness: "claude",
  state: "working",
  yours: true,
  since: new Date(Date.now() - 12 * 60_000).toISOString(),
} as const;

export const SUMMARY = new RemoteHostSummary({
  version: "0.9.2",
  tools: ["delegate", "session"],
  grant: ["read", "start", "turn"],
  workspaces: [{ name: "polaris" }, { name: "site" }],
  workspacesOmitted: 0,
  harnesses: [{ kind: "claude", isDefault: true, models: ["opus", "sonnet"] }],
  sessions: [SESSION],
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
  summary: () => Effect.succeed(SUMMARY),
  call: (_token, tool) => Effect.succeed(startedSession(tool)),
};
