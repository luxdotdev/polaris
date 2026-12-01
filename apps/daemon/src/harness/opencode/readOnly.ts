/**
 * The Reviewer's OpenCode session: OpenCode has no OS sandbox, so a read-only session gets no
 * shell, no writes and no network, by ruleset, on the `plan` agent. See ADR 0055.
 */
import type { PermissionMode } from "@polaris/protocol";
import { Effect } from "effect";
import { type ReadConfinement, readConfinement } from "../confinement.ts";
import type { HarnessError } from "../HarnessDriver.ts";
import { agentFor, rulesetFor } from "./mapping.ts";
import type * as P from "./protocol.ts";
import { opencodeError } from "./Server.ts";

/** OpenCode's tools that only read the session's directory, or keep its todo list. */
const READS = ["read", "glob", "grep", "list", "lsp", "todowrite", "todoread"];

/** Tools whose permission pattern is the path they open: a hidden path stays closed to them. */
const PATH_TOOLS = ["read", "list"];

/**
 * Everything denied, then the reading tools allowed, then the hidden paths denied again.
 * OpenCode applies the last matching rule, and drops a tool whose `*` rule is deny.
 */
export const readOnlyRuleset = (confinement: ReadConfinement): P.PermissionRuleset => [
  { permission: "*", pattern: "*", action: "deny" },
  ...READS.map((permission) => ({ permission, pattern: "*", action: "allow" as const })),
  ...confinement.hidden.flatMap((path) =>
    PATH_TOOLS.flatMap((permission) =>
      [path, `${path}/*`].map((pattern) => ({ permission, pattern, action: "deny" as const }))
    )
  ),
];

/** How an OpenCode session runs: its directory, its session ruleset and the agent prompts go to. */
export interface SessionPermissions {
  readonly cwd: string;
  readonly ruleset: P.PermissionRuleset;
  readonly agent: string | undefined;
  /** A read-only session keeps its ruleset whatever permission mode it is switched to. */
  readonly readOnly: boolean;
}

/** The ruleset a permission mode gives; for a read-only session, its confinement's, always. */
export const permissionsFor = (
  permissions: SessionPermissions,
  mode: PermissionMode
): SessionPermissions =>
  permissions.readOnly
    ? permissions
    : { ...permissions, ruleset: rulesetFor(mode), agent: agentFor(mode) };

/**
 * A read-only session runs in its checkout's canonical path on the `plan` agent with
 * `readOnlyRuleset`; a checkout that holds home can't be confined, so it doesn't start.
 */
export const sessionPermissions = (options: {
  readonly cwd: string;
  readonly permissionMode: PermissionMode;
  readonly readOnly?: boolean;
}): Effect.Effect<SessionPermissions, HarnessError> =>
  options.readOnly === true
    ? Effect.tryPromise({
        try: () => readConfinement(options.cwd),
        catch: (cause) => opencodeError("Could not keep the reviewer to its checkout", cause),
      }).pipe(
        Effect.map((confinement) => ({
          cwd: confinement.root,
          ruleset: readOnlyRuleset(confinement),
          agent: "plan",
          readOnly: true,
        }))
      )
    : Effect.succeed({
        cwd: options.cwd,
        ruleset: rulesetFor(options.permissionMode),
        agent: agentFor(options.permissionMode),
        readOnly: false,
      });
