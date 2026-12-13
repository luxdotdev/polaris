/** Shared fixtures for the agent tools across books: Worktrees, tool calls and stored rows. */
import {
  DomainEvent,
  type SessionId,
  VULNERABILITY_VIEW_META,
  VulnerabilityCheckout,
  Worktree,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect, type Schema } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { fixtureSession, HOME, layerAt } from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { sessionVulnerabilityTools } from "../sessions/vulnerabilities.ts";
import { idempotency } from "./idempotency.ts";
import { vulnerabilityTools } from "./vulnerabilities.ts";

export const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

/** A Worktree of HOME at `path` on `branch`, and a session working in it. */
export const worktreeAt = (id: WorktreeId, path: string, branch: string, sessionId: SessionId) => [
  DomainEvent.cases.WorktreeDetected.make({
    worktree: new Worktree({
      id,
      workspaceId: HOME,
      path,
      branch,
      head: "0123456789012345678901234567890123456789",
      createdBySessionId: sessionId,
      isMain: false,
    }),
  }),
  DomainEvent.cases.SessionCreated.make({
    session: fixtureSession(sessionId, HOME, "claude", "claude-opus-5-5", {
      cwd: path,
      worktreeId: id,
    }),
  }),
];

/** Calls a vulnerability tool as `sessionId`: its text, whether it was refused, and its view. */
export const toolsOf = (service: typeof Vulnerabilities.Service) => (sessionId: SessionId) => {
  const tools = vulnerabilityTools(
    { sessionId, ids: idempotency() },
    { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
  );

  return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
    Effect.promise(async () => {
      const result = await tools.find((tool) => tool.name === name)!.call(input);

      return {
        error: result.isError === true,
        text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
        view: result._meta?.[VULNERABILITY_VIEW_META],
      };
    });
};

/** Every stored record of HOME. */
export const stored = Effect.gen(function* () {
  const service = yield* Vulnerabilities;
  const all = yield* service.selected(HOME, VulnerabilityCheckout.cases.All.make({}));

  return all.book.vulnerabilities;
});

export const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));
