/**
 * How an OpenCode session is permitted, and why it can't be the Reviewer's: OpenCode has no
 * OS sandbox, and on 2.x its ruleset can't keep a session to its checkout. See ADR 0055.
 */
import type { PermissionMode } from "@polaris/protocol";
import { Effect } from "effect";
import type { HarnessError } from "../HarnessDriver.ts";
import { agentFor, rulesetFor } from "./mapping.ts";
import type * as P from "./protocol.ts";
import { opencodeError } from "./Server.ts";

/**
 * Shown when a read-only session is asked for. On OpenCode 2.4.3 `grep` and `glob` are checked
 * by their pattern, not the path they search, and follow a symlink out of the checkout.
 */
export const READ_ONLY_REFUSED =
  "OpenCode can't keep the reviewer to its checkout yet. Choose Claude Code or Codex as the reviewer.";

/** How an OpenCode session runs: its directory, its session ruleset and the agent that answers. */
export interface SessionPermissions {
  readonly cwd: string;
  readonly ruleset: P.PermissionRuleset;
  readonly agent: string;
}

/** The ruleset and agent a permission mode gives. */
export const permissionsFor = (
  permissions: SessionPermissions,
  mode: PermissionMode
): SessionPermissions => ({ ...permissions, ruleset: rulesetFor(mode), agent: agentFor(mode) });

/** A session's permissions as it opens; a read-only one is refused (`READ_ONLY_REFUSED`). */
export const sessionPermissions = (options: {
  readonly cwd: string;
  readonly permissionMode: PermissionMode;
  readonly readOnly?: boolean;
}): Effect.Effect<SessionPermissions, HarnessError> =>
  options.readOnly === true
    ? Effect.fail(opencodeError(READ_ONLY_REFUSED))
    : Effect.succeed({
        cwd: options.cwd,
        ruleset: rulesetFor(options.permissionMode),
        agent: agentFor(options.permissionMode),
      });
