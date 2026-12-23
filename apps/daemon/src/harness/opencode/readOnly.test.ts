import { afterEach, describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { openSession } from "./OpenCodeSession.ts";
import { permissionsFor, READ_ONLY_REFUSED, sessionPermissions } from "./readOnly.ts";
import { rulesetFor } from "./mapping.ts";
import { CWD, makeFakeServer, onCleanup, stopFakes } from "./testing/FakeServer.ts";

afterEach(stopFakes);

/**
 * Why a read-only OpenCode is refused, measured on OpenCode 2.4.3 under a ruleset that denied
 * everything but `read`, `glob` and `grep` (and denied the checkout's hidden paths to them):
 *
 * - `grep` and `glob` are checked by their pattern, never the `path` they search: with
 *   `etclink -> /etc` in the checkout, `grep pattern "localhost" path "etclink"` returned 56
 *   matches from `/etc`, and searching `.git` read the hidden directory;
 * - `read` is checked by the path relative to the session's directory, so a deny of the
 *   absolute `…/.git/*` never matched: `read .git/config`, `read gitlink/config` (a symlink
 *   to `.git`) and `read etclink/hosts` all succeeded;
 * - `external_directory` compares paths lexically, so a symlink inside the checkout passes.
 *
 * The work that allows it again must make `grep path=etclink` fail (ADR 0055).
 */
describe("a read-only OpenCode session", () => {
  test("is refused with a plain reason, before a server starts or anything reaches OpenCode", async () => {
    const fake = makeFakeServer();
    onCleanup(fake.stop);
    let leased = 0;
    const base = fake.asServer();

    const server = {
      ...base,
      lease: Effect.suspend(() => {
        leased += 1;

        return base.lease;
      }),
    };

    const failed = await Effect.runPromise(
      Effect.flip(
        Effect.scoped(
          openSession(
            { server },
            {
              sessionId: SessionId.make("reviewer"),
              cwd: CWD,
              permissionMode: "full-access",
              model: null,
              effort: null,
              resumeCursor: null,
              readOnly: true,
            }
          )
        )
      )
    );

    expect(failed.message).toBe(
      "OpenCode can't keep the reviewer to its checkout yet. Choose Claude Code or Codex as the reviewer."
    );
    expect(failed.message).toBe(READ_ONLY_REFUSED);
    expect(leased).toBe(0);
    expect(fake.requests).toEqual([]);
  });

  test("any other session runs in its directory with its mode's rules and agent", async () => {
    const opened = await Effect.runPromise(
      sessionPermissions({ cwd: CWD, permissionMode: "plan", readOnly: false })
    );

    expect(opened).toEqual({ cwd: CWD, ruleset: rulesetFor("plan"), agent: "plan" });
    expect(permissionsFor(opened, "auto")).toEqual({
      cwd: CWD,
      ruleset: rulesetFor("auto"),
      agent: "build",
    });
  });
});
