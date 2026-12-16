/** One isolated development Host for the Web App integration test. Closing stdin ends its scope. */
import { join } from "node:path";
import { RequestId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { Engine } from "../../engine/Engine.ts";
import { EngineRpcHandlers } from "../../engine/rpc.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The Engine’s test fakes have no Layer.
import { engineLayer, fakeRepo, makeFakes, makeFakeDriver } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { HostSecrets } from "../../secrets/index.ts";
import { daemonCapabilities } from "../serve.ts";
import { startServer } from "../server.ts";

const [root, relayDefaultUrl, issuer, loopback, version] = process.argv.slice(2);

if (!root || !relayDefaultUrl || !issuer || !loopback)
  throw new Error("Missing test Host configuration");

const driver = makeFakeDriver("codex", {
  onTurn: ({ turnId, prompt }) => {
    if (prompt === "Read the project")
      return [HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })];

    return [
      HarnessEvent.ApprovalRequested({
        turnId,
        requestId: RequestId.make("test"),
        kind: "command",
        title: prompt,
        detail: null,
        options: [],
      }),
    ];
  },
});

const run = Effect.gen(function* () {
  const engine = yield* Engine;
  fakeRepo(root);
  yield* startServer({
    root,
    socketPath: join(root, "d.sock"),
    lockPath: join(root, "d.lock"),
    secrets: HostSecrets.memory(),
    relayDefaultUrl,
    webAppFetch: async (url, init) => {
      if (new URL(url).origin !== issuer) throw new Error("Unexpected issuer");
      const response = await fetch(url.replace(issuer, loopback), init);

      return new Response(response.body, response);
    },
    handlers: EngineRpcHandlers.pipe(Layer.provide(Layer.succeed(Engine, engine))),
    capabilities:
      version === "legacy"
        ? daemonCapabilities.filter((c) => c !== "web-app-access")
        : daemonCapabilities,
  });
  console.log("Test Host listening");
  yield* Effect.promise(() => Bun.stdin.text());
});

await Effect.runPromise(
  run.pipe(
    Effect.scoped,
    Effect.provide(
      engineLayer({ filename: join(root, "events.sqlite"), drivers: [driver], fakes: makeFakes() })
    )
  )
);
