import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { connectRpc, socketTransport } from "@polaris/client";
import { Effect } from "effect";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";

const cli = async (main: string, env: Record<string, string | undefined>, args: string[]) => {
  const child = Bun.spawn([process.execPath, main, "extension", ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: await child.exited,
    out: await new Response(child.stdout).text(),
    err: await new Response(child.stderr).text(),
  };
};

test("the real CLI lists Pairings but leaves pairing and revoking to the Desktop App", async () => {
  const home = newTempDir("polaris-ext-cli-", { short: true });
  const main = resolve(import.meta.dir, "../main.ts");

  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    POLARIS_HOME: home,
    POLARIS_HOST_SOCKET: localEndpoint(home),
    POLARIS_BENCH_HARNESS: "1",
    POLARIS_SESSION_ID: undefined,
    POLARIS_BINARY: undefined,
  };

  const daemon = Bun.spawn([process.execPath, main, "serve", "--foreground"], {
    env,
    stdout: "pipe",
    stderr: "ignore",
  });

  try {
    const reader = daemon.stdout.getReader();
    let logs = "";

    while (!logs.includes("Daemon listening on")) {
      const chunk = await reader.read();

      if (chunk.done) throw new Error(`Daemon stopped: ${logs}`);
      logs += new TextDecoder().decode(chunk.value);
    }

    reader.releaseLock();

    // The Desktop App pairs; a terminal holds no user key (ADR 0100).
    const desktopPair = (name: string) =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* socketTransport(localEndpoint(home));
            const { client } = yield* connectRpc(transport);
            yield* client.hello({
              clientName: "test",
              clientVersion: "0",
              deviceLabel: "test",
              capabilities: [],
              ...TEST_USER_KEY,
            });

            return yield* client["extensions.pair"]({ name, grant: ["read", "approve"] });
          })
        )
      );

    const refusedPair = await cli(main, env, ["pair", "--name", "Agent", "--allow", "approve"]);
    expect(refusedPair.code).toBe(1);
    expect(refusedPair.err).toContain("needs the Desktop App: use Settings › Extensions");

    const raycast = await desktopPair("Raycast");
    const unsafeName = "Phone\u001b]52;c;clipboard\u0007\n\u202ename";
    const unsafe = await desktopPair(unsafeName);

    const listed = await cli(main, env, ["list"]);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(
      `${raycast.pairing.id}  ·  Raycast  ·  read, approve  ·  not used yet`
    );
    expect(listed.out).toContain("Phone\\u001b]52;c;clipboard\\u0007\\u000a\\u202ename");
    expect(listed.out + listed.err).not.toContain(raycast.token);
    expect(listed.out).not.toContain(unsafe.token);

    const refusedRevoke = await cli(main, env, ["revoke", raycast.pairing.id]);
    expect(refusedRevoke.code).toBe(1);
    expect(refusedRevoke.err).toContain("needs the Desktop App");
    expect((await cli(main, env, ["list"])).out).not.toMatch(/revoked /);

    const invalid = await cli(main, env, ["bad\u001b[2J\ncommand"]);
    expect(invalid.code).toBe(2);
    expect(invalid.err).toContain('unknown command "bad\\u001b[2J\\u000acommand"');
  } finally {
    daemon.kill("SIGTERM");
    await daemon.exited;
    await removeTempDirSettled(home);
  }
}, 60_000);
