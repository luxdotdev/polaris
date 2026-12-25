/**
 * An agent's Vulnerability tools: checkout, Harness and Model come from the session, never
 * from arguments, and every book they answer is the one that session may see (ENG-1102).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type CommandId,
  type SessionId,
  VulnerabilityCheckout,
  type VulnerabilityId,
} from "@polaris/protocol";
import { Effect } from "effect";
import {
  type LeadDismissCall,
  refuseUnobservedLeadDismiss,
  type VerifyLeadDismissCall,
} from "../../engine/leadDismissCall.ts";
import { resolveVulnerability } from "../../store/vulnerabilities.ts";
import type { LeadCommand, VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import type { Vulnerabilities } from "../../vulnerabilities/service.ts";

/** Where the Codex Security plugin keeps its scans; an agent may import from there. */
export const codexSecurityScans = () =>
  join(
    process.env["CODEX_HOME"] ?? join(homedir(), ".codex"),
    "state/plugins/codex-security/scans"
  );

export type VulnerabilitySessionTools = ReturnType<typeof sessionVulnerabilityTools>;

export const sessionVulnerabilityTools = (
  vulnerabilities: Vulnerabilities["Service"],
  verifyLeadDismissCall: VerifyLeadDismissCall = refuseUnobservedLeadDismiss
) => ({
  /** The calling session's checkout book, with the session as its caller. */
  book: Effect.fnUntraced(function* (sessionId: SessionId) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    return { caller, book: yield* vulnerabilities.seenBy(sessionId, workspaceId) };
  }),
  /** ADR 0129: earlier books at the session's path, which its own book may be missing. */
  earlierHere: Effect.fnUntraced(function* (sessionId: SessionId) {
    const { workspaceId } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.earlierHere(sessionId, workspaceId);
  }),
  /** ADR 0146: another book as the calling session may read it (`seenIn`). */
  bookIn: Effect.fnUntraced(function* (sessionId: SessionId, checkout: VulnerabilityCheckout) {
    const { workspaceId } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.seenIn(sessionId, workspaceId, checkout);
  }),
  /**
   * ADR 0146: the calling session decides as its Constellation's Lead. The commit binds the
   * session to its Lead seats (`asLead`); answers the record as stored after it.
   */
  decideAsLead: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    command: LeadCommand,
    call: LeadDismissCall
  ) {
    yield* verifyLeadDismissCall(sessionId, call);
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    const book = yield* vulnerabilities.command({
      workspaceId,
      caller,
      commandId,
      command,
    });

    return resolveVulnerability(book, command.vulnerabilityId) ?? null;
  }),
  /**
   * ADR 0146: a fix or a dismissal proposal on `home`, a record of another book. Decided and
   * answered through the agent choke point (`command`) without extra replays.
   */
  runHome: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    command: VulnerabilityCommand,
    home: VulnerabilityId
  ) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);
    const book = yield* vulnerabilities.command({ workspaceId, caller, commandId, command, home });

    return { book };
  }),
  /** One command from the calling session; answers its projected checkout book after it. */
  run: Effect.fnUntraced(function* (
    sessionId: SessionId,
    commandId: CommandId,
    command: VulnerabilityCommand
  ) {
    const { workspaceId, caller } = yield* vulnerabilities.agent(sessionId);

    return yield* vulnerabilities.command({ workspaceId, caller, commandId, command });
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
