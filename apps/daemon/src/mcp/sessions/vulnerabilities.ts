/** An agent's Vulnerability tools: Workspace, Harness and Model come from the session, never from arguments. */
import type {
  CommandId,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  VulnerabilityId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import type { Vulnerabilities } from "../../vulnerabilities/service.ts";

export type VulnerabilitySessionTools = ReturnType<typeof sessionVulnerabilityTools>;

export const sessionVulnerabilityTools = (vulnerabilities: Vulnerabilities["Service"]) => ({
  /** The calling session's Workspace book, with the session as its caller. */
  book: Effect.fnUntraced(function* (sessionId: SessionId) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    return { caller, book: yield* vulnerabilities.book(workspaceId) };
  }),
  /** One command from the calling session; answers its Workspace's book after it. */
  run: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    command: VulnerabilityCommand
  ) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.command({ workspaceId, caller, commandId, command });
  }),
  linkFinding: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    vulnerabilityId: VulnerabilityId,
    finding: { readonly summaryId: RiskSummaryId; readonly findingId: RiskFindingId }
  ) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.linkFinding({
      workspaceId,
      caller,
      commandId,
      vulnerabilityId,
      ...finding,
    });
  }),
});
