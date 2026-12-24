/**
 * What the installed `codex` asks its model server for after a Daybreak Turn (ADR 0147, V-434).
 * The server is a local fake and the sign-in a made-up key, so it costs nothing. Opt in with:
 *
 *   POLARIS_E2E_CODEX=1 bun test apps/daemon/src/harness/codex/daybreakSwitch.test.ts
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Effect, Queue, Schema } from "effect";
import { findExecutable } from "../../platform/executable.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { Incoming, connectProcess } from "./RpcConnection.ts";
import type * as P from "./protocol.ts";
import { harnessCallOf } from "./slash.ts";

const enabled = process.env.POLARIS_E2E_CODEX === "1";

const modelRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ access_programs: Schema.optional(Schema.Struct({ cyber: Schema.String })) })
  )
);

const threadIdOf = Schema.decodeUnknownSync(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) })
);

const REPLY = [
  { type: "response.created", response: { id: "r1" } },
  {
    type: "response.output_item.done",
    item: {
      type: "message",
      role: "assistant",
      id: "m1",
      content: [{ type: "output_text", text: "ok" }],
    },
  },
  {
    type: "response.completed",
    response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
  },
]
  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  .join("");

/** Records the program each model request names; null when it names none. */
const fakeModelServer = (programs: Array<string | null>) =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      if (request.headers.get("upgrade") !== null) return new Response(null, { status: 426 });

      if (!new URL(request.url).pathname.endsWith("/responses")) return Response.json({});

      const raw = await request.bytes();

      const body =
        request.headers.get("content-encoding") === "zstd" ? Bun.zstdDecompressSync(raw) : raw;

      programs.push(modelRequest(new TextDecoder().decode(body)).access_programs?.cyber ?? null);

      return new Response(REPLY, { headers: { "content-type": "text/event-stream" } });
    },
  });

const startCodex = async (home: string, port: number) => {
  const base = `http://127.0.0.1:${port}`;
  await Bun.write(join(home, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-fake" }));
  await Bun.write(
    join(home, "config.toml"),
    `openai_base_url = "${base}/v1"\nchatgpt_base_url = "${base}/chat"\nmodel = "gpt-6-sol"\n[analytics]\nenabled = false\n`
  );
  const unreachable = "http://127.0.0.1:9";

  return Bun.spawn([findExecutable("codex") ?? "codex", "app-server"], {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CODEX_HOME: home,
      HTTP_PROXY: unreachable,
      HTTPS_PROXY: unreachable,
      NO_PROXY: "127.0.0.1",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
};

test.skipIf(!enabled)(
  "Codex doesn't carry Daybreak Blue from a Turn into /compact, /review or a later Turn",
  async () => {
    const home = newTempDir("polaris-codex-daybreak-");
    const programs: Array<string | null> = [];
    const server = fakeModelServer(programs);
    const codex = await startCodex(home, server.port ?? 0);

    const program = Effect.gen(function* () {
      const conn = yield* connectProcess(codex);
      yield* conn.request("initialize", {
        clientInfo: { name: "polaris", title: "Polaris", version: "1" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      yield* conn.notify("initialized");

      const { thread } = threadIdOf(
        yield* conn.request("thread/start", {
          cwd: home,
          approvalPolicy: "never",
          sandbox: "read-only",
        })
      );

      const run = Effect.fnUntraced(function* (
        method: string,
        params: Parameters<typeof conn.request>[1]
      ) {
        const before = programs.length;
        yield* conn.request(method, params);

        while (true) {
          const message = yield* Queue.take(conn.incoming);

          if (Incoming.$is("Notification")(message) && message.method === "turn/completed") break;
        }

        return [...new Set(programs.slice(before))];
      });

      const input: P.ClientParams["turn/start"]["input"] = [
        { type: "text", text: "hi", text_elements: [] },
      ];

      const daybreak = run("turn/start", {
        threadId: thread.id,
        input,
        cyberAccessProgram: "daybreakBlue",
      });

      const native = Effect.fnUntraced(function* (prompt: string) {
        const call = harnessCallOf(prompt, thread.id);

        return call === null ? ["not a Codex call"] : yield* run(call.method, call.params);
      });

      return [
        yield* daybreak,
        yield* native("/compact"),
        yield* daybreak,
        yield* native("/review look for bugs"),
        yield* daybreak,
        yield* run("turn/start", { threadId: thread.id, input }),
      ];
    });

    try {
      expect(await Effect.runPromise(Effect.scoped(program))).toEqual([
        ["daybreak_blue"],
        [null],
        ["daybreak_blue"],
        [null],
        ["daybreak_blue"],
        [null],
      ]);
    } finally {
      codex.kill();
      await codex.exited;
      await server.stop(true);
      removeTempDir(home);
    }
  },
  60_000
);
