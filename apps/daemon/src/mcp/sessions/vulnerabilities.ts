/**
 * An agent's Vulnerability tools: checkout, Harness and Model come from the session, never
 * from arguments, and every book they answer is the one that session may see (ENG-1102).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommandId, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import type { Vulnerabilities } from "../../vulnerabilities/service.ts";

/** Where the Codex Security plugin keeps its scans; an agent may import from there. */
export const codexSecurityScans = () =>
  join(
    process.env["CODEX_HOME"] ?? join(homedir(), ".codex"),
    "state/plugins/codex-security/scans"
  );

export type VulnerabilitySessionTools = ReturnType<typeof sessionVulnerabilityTools>;

export const sessionVulnerabilityTools = (vulnerabilities: Vulnerabilities["Service"]) => ({
  /** The calling session's checkout book, with the session as its caller. */
  book: Effect.fnUntraced(function* (sessionId: SessionId) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    const book = yield* vulnerabilities.book(workspaceId, undefined, sessionId);

    return { caller, book: yield* vulnerabilities.seenBy(sessionId, book) };
  }),
  /** One command from the calling session; answers its checkout book after it. */
  run: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    command: VulnerabilityCommand
  ) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    const book = yield* vulnerabilities.command({ workspaceId, caller, commandId, command });

    return yield* vulnerabilities.seenBy(sessionId, book);
  }),
  /**
   * Import a report from the session's Workspace, its working directory or the Codex Security
   * scans; a relative path resolves against the working directory.
   */
  importReport: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    path: string
  ) {
    const { workspaceId, caller, cwd, root } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.importReport({
      workspaceId,
      caller,
      commandId,
      path,
      base: cwd,
      roots: [cwd, ...(root === null ? [] : [root]), codexSecurityScans()],
    });
  }),
});
