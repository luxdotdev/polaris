/** Builders for the `/api/event` payloads `opencode serve` 2.x sends, for tests. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Metadata, Payload } from "../protocol.ts";

let created = 1_796_160_000_000;

const event = <T extends object>(type: string, data: T) => ({
  id: `evt_${crypto.randomUUID()}`,
  type,
  created: (created += 10),
  data,
});

export interface Tokens {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

const tokensOf = (tokens: Tokens) => ({
  input: tokens.input,
  output: tokens.output,
  reasoning: 0,
  cache: { read: tokens.cached, write: 0 },
});

export const events = (sessionID: string) => ({
  /** A message in the session's inbox that Polaris didn't send (typed in the TUI). */
  enqueued: (inboxID: string, text: string) =>
    event("session.inbox.enqueued", {
      sessionID,
      inboxID,
      item: { type: "user", payload: { text }, delivery: "steer" },
    }),
  /** A background Subagent's report, as OpenCode writes it into its parent's inbox. */
  subagentReport: (inboxID: string, childID: string) =>
    event("session.inbox.enqueued", {
      sessionID,
      inboxID,
      item: {
        type: "synthetic",
        payload: {
          text: `<background-result kind="subagent" sessionID="${childID}" />`,
          metadata: { source: "subagent", childID, agent: "general", state: "completed" },
        },
        delivery: "steer",
      },
    }),
  /** OpenCode gave an inbox item to the agent, or cancelled it before it did. */
  delivered: (inboxID: string) => event("session.inbox.delivered", { sessionID, inboxID }),
  cancelled: (inboxID: string) => event("session.inbox.cancelled", { sessionID, inboxID }),
  started: () => event("session.execution.started", { sessionID }),
  succeeded: () => event("session.execution.succeeded", { sessionID }),
  interrupted: () => event("session.execution.interrupted", { sessionID, reason: "user" }),
  failed: (type: string, message: string) =>
    event("session.execution.failed", { sessionID, error: { type, message } }),
  created: (child: string, extra: { readonly title?: string; readonly agent?: string } = {}) =>
    event("session.created", {
      sessionID: child,
      parentID: sessionID,
      model: { id: "big-pickle", providerID: "opencode" },
      ...extra,
    }),
  renamed: (title: string) => event("session.renamed", { sessionID, title }),
  stepStarted: (assistantMessageID: string, model = { id: "big-pickle", providerID: "opencode" }) =>
    event("session.step.started", { sessionID, agent: "build", model, assistantMessageID }),
  /** A finished model call carrying `input` (fresh) and `cached` (read) tokens, writing `output`. */
  stepEnded: (assistantMessageID: string, tokens: Tokens) =>
    event("session.step.ended", {
      sessionID,
      assistantMessageID,
      finish: "stop",
      tokens: tokensOf(tokens),
    }),
  textDelta: (assistantMessageID: string, delta: string, ordinal = 0) =>
    event("session.text.delta", { sessionID, assistantMessageID, ordinal, delta }),
  text: (assistantMessageID: string, text: string, ordinal = 0) =>
    event("session.text.ended", { sessionID, assistantMessageID, ordinal, text }),
  reasoningStarted: (assistantMessageID: string, ordinal = 0) =>
    event("session.reasoning.started", { sessionID, assistantMessageID, ordinal }),
  reasoning: (assistantMessageID: string, text: string, ordinal = 0) =>
    event("session.reasoning.ended", { sessionID, assistantMessageID, ordinal, text }),
  /** A tool call from its first input to `session.tool.called`. */
  toolCalled: (id: string, name: string, input: Metadata) => [
    event("session.tool.input.started", { sessionID, assistantMessageID: "msg_a", id, name }),
    event("session.tool.called", { sessionID, assistantMessageID: "msg_a", id, input }),
  ],
  toolProgress: (id: string, metadata: Metadata) =>
    event("session.tool.progress", { sessionID, assistantMessageID: "msg_a", id, metadata }),
  toolSuccess: (id: string, text: string, metadata: Metadata = {}) =>
    event("session.tool.success", {
      sessionID,
      assistantMessageID: "msg_a",
      id,
      content: [{ type: "text", text }],
      metadata,
    }),
  toolFailed: (id: string, type: string, message: string) =>
    event("session.tool.failed", {
      sessionID,
      assistantMessageID: "msg_a",
      id,
      error: { type, message },
    }),
  compactionStarted: (reason: "manual" | "auto") =>
    event("session.compaction.started", { sessionID, reason }),
  compactionEnded: (reason: "manual" | "auto", tokens?: Tokens) =>
    event("session.compaction.ended", {
      sessionID,
      reason,
      text: "summary",
      tokens: tokens === undefined ? undefined : tokensOf(tokens),
    }),
  permission: (id: string, action: string, resources: ReadonlyArray<string>, metadata = {}) =>
    event("permission.asked", { id, sessionID, action, resources, save: [], metadata }),
  permissionReplied: (requestID: string, reply: "once" | "always" | "reject") =>
    event("permission.replied", { sessionID, requestID, reply }),
  form: (id: string, fields: ReadonlyArray<object>) =>
    event("form.created", {
      form: { id, sessionID, title: "Questions", metadata: { kind: "question" }, fields },
    }),
  formReplied: (id: string) => event("form.replied", { id, sessionID, answer: {} }),
  formCancelled: (id: string) => event("form.cancelled", { id, sessionID }),
});

/** A recorded fixture: one `/api/event` payload per line. */
export const readFixture = (name: string): ReadonlyArray<Payload> =>
  readFileSync(join(import.meta.dir, "..", "fixtures", name), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): Payload => JSON.parse(line));
