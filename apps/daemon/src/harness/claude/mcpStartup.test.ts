/** Claude Code takes the first prompt without waiting for the user's MCP servers (ENG-1336). */
import { afterEach, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { FakeClaude } from "./fakeClaude.ts";

const WAIT = "CLAUDE_CODE_MCP_STARTUP_WAIT_MS";

const inherited = process.env[WAIT];

afterEach(() => {
  if (inherited === undefined) delete process.env[WAIT];
  else process.env[WAIT] = inherited;
});

/** The wait the session's `claude` starts with, when the Daemon's own environment has `own`. */
const waitWith = async (own: string | undefined) => {
  if (own === undefined) delete process.env[WAIT];
  else process.env[WAIT] = own;

  const fake = new FakeClaude();
  const driver = makeClaudeDriver({ query: fake.query, claudePath: () => "/opt/bin/claude" });
  await Effect.runPromise(
    Effect.scoped(
      driver.open({
        sessionId: SessionId.make("s"),
        cwd: "/work/repo",
        permissionMode: "supervised",
        model: null,
        effort: null,
        resumeCursor: null,
      })
    )
  );

  return fake.options?.env?.[WAIT];
};

test("a session starts without the MCP wait, unless the user set one", async () => {
  expect(await waitWith(undefined)).toBe("0");
  expect(await waitWith("5000")).toBe("5000");
});
