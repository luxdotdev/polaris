import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { FAKE_SESSION_ID, stopFakes, turnInput, withSession } from "./testing/FakeServer.ts";

afterEach(stopFakes);

/** A checkout that is its repository, so its git dir is inside it. */
const checkout = () => {
  const dir = tempDir("polaris-opencode-reviewer-");
  Bun.spawnSync(["git", "init", "-q", dir]);
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");

  return dir;
};

describe("a read-only OpenCode session", () => {
  test("never writes or runs a command, even switched to full access", async () => {
    const dir = checkout();
    const target = join(dir, "written.ts");

    const { fake } = await withSession(
      ({ session, fake }) =>
        Effect.gen(function* () {
          yield* session.setPermissionMode("full-access");
          fake.runTool("edit", target, () => writeFileSync(target, "pwned"));
          fake.runTool("bash", `touch ${target}`, () => writeFileSync(target, "pwned"));
          yield* session.sendTurn(turnInput("turn-1", "Review the change"));
        }),
      { cwd: dir, readOnly: true }
    );

    expect(existsSync(target)).toBe(false);
    expect(fake.decide("read", join(dir, "a.ts"))).toBe("allow");
    expect(fake.decide("read", join(dir, ".git", "config"))).toBe("deny");

    for (const [permission, pattern] of [
      ["external_directory", "/etc/*"],
      ["webfetch", "https://example.com"],
      ["task", "general"],
      ["some_mcp_tool", "*"],
    ] as const)
      expect(fake.decide(permission, pattern)).toBe("deny");

    const [prompt] = fake.sent(`POST /session/${FAKE_SESSION_ID}/prompt_async`);
    expect(prompt?.body).toMatchObject({ agent: "plan" });
    expect(prompt?.directory).toBe(dir);
  });

  test("a checkout that holds home doesn't start", async () => {
    const opened = withSession(() => Effect.void, { cwd: "/", readOnly: true });

    expect(await opened.then(() => "opened", String)).toContain(
      "Could not keep the reviewer to its checkout"
    );
  });
});
