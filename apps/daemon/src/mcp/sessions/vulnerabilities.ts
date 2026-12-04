/**
 * An agent's Vulnerability tools: Workspace, Harness and Model come from the session, never
 * from arguments, and every book they answer is the one that session may see (ENG-1102).
 */
import type { CommandId, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import type { Vulnerabilities } from "../../vulnerabilities/service.ts";

export type VulnerabilitySessionTools = ReturnType<typeof sessionVulnerabilityTools>;

export const sessionVulnerabilityTools = (vulnerabilities: Vulnerabilities["Service"]) => ({
  /** The calling session's Workspace book, with the session as its caller. */
  book: Effect.fnUntraced(function* (sessionId: SessionId) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    const book = yield* vulnerabilities.book(workspaceId);

    return { caller, book: yield* vulnerabilities.seenBy(sessionId, book) };
  }),
  /** One command from the calling session; answers its Workspace's book after it. */
  run: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    command: VulnerabilityCommand
  ) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    const book = yield* vulnerabilities.command({ workspaceId, caller, commandId, command });

    return yield* vulnerabilities.seenBy(sessionId, book);
  }),
});
