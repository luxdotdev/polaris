import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import { CapabilityProbe } from "@polaris/client/prediction/probe";
import { Effect, Layer, Predicate } from "effect";
import { predictionCapabilityLayer } from "./capability.ts";
import { ManagedServer } from "./managed/server.ts";
import { ManagedModelServer } from "./managed/service.ts";
import { startServer } from "../transport/server.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

test("Capability RPC discovers configured endpoints, isolates bad responses and negotiates support", async () => {
  let calls = 0;

  const endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      calls++;

      return new URL(request.url).pathname === "/v1/models"
        ? Response.json({ data: [{ id: "tplace-custom-model" }] })
        : Response.json({ error: "not ollama" }, { status: 404 });
    },
  });

  const root = newTempDir("pl-predict-cap-", { short: true });
  const endpointOrigin = `http://127.0.0.1:${endpoint.port}`;

  // Only hit our ephemeral test server; refuse default host ports immediately.
  // SAFETY: fetch is only invoked with URL strings and optional RequestInit by CapabilityProbe.
  const isolatedFetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = Predicate.isString(input) ? input : input instanceof URL ? input.href : input.url;

    if (!url.startsWith(endpointOrigin)) return Promise.reject(new Error("blocked host port"));

    return fetch(input, init);
  }) as typeof fetch;

  const probe = new CapabilityProbe({
    now: () => 1_700_000_000_000,
    facts: async () => ({
      chip: "Test Chip",
      ramBytes: 16 * 1024 ** 3,
      cpuCores: 8,
      gpu: "Apple",
      gpuMemoryBytes: 16 * 1024 ** 3,
      unifiedMemory: true,
      load: 0.5,
    }),
    fetch: isolatedFetch,
  });

  const managed = Layer.effect(
    ManagedModelServer,
    Effect.acquireRelease(
      Effect.sync(() => new ManagedServer({ defaultDir: join(root, "models") })),
      (server) => Effect.sync(() => server.dispose())
    )
  );

  try {
    const results = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* startServer({
            root,
            socketPath: join(root, "daemon.sock"),
            lockPath: join(root, "daemon.lock"),
            handlers: predictionCapabilityLayer({ probe, managed }),
            capabilities: ["prediction.capability"],
          });
          const transport = yield* socketTransport(join(root, "daemon.sock"));
          const rpc = yield* connectRpc(transport);

          const hello = yield* rpc.client.hello({
            clientName: "tplace",
            clientVersion: "0",
            deviceLabel: "fixture",
            capabilities: [],
            ...TEST_USER_KEY,
          });

          const input = { endpoints: [endpointOrigin] };
          const first = yield* rpc.client["prediction.capability"](input);
          const second = yield* rpc.client["prediction.capability"](input);

          return { hello, first, second };
        })
      )
    );

    expect(results.hello.capabilities).toContain("prediction.capability");
    expect(
      results.first.endpoints.find((entry) => entry.models.includes("tplace-custom-model"))?.kind
    ).toBe("openai");
    expect(results.first.machine.ramBytes).toBe(16 * 1024 ** 3);
    expect(results.first).toEqual(results.second);
    expect(calls).toBe(2);
  } finally {
    await endpoint.stop(true);
    removeTempDir(root);
  }
}, 60_000);
