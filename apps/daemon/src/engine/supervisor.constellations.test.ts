import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, type HarnessKind, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { ConstellationHarness } from "../constellation/composition/attachments.ts";
import { attachmentProvider } from "../constellation/composition/provider.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { TransferStorage } from "../constellation/transfers/storage.ts";
import { driverCapabilities } from "../harness/capabilities.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { fakeCommands } from "../mcp/testing.ts";
import { VisualsSettingsStore } from "../visuals/index.ts";
import { HOST } from "./constellation.testing.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

test("standalone fx receives the Polaris session tools without the Constellation plan tool", async () => {
  const copilot = makeFakeDriver("copilot", { constellations: true });
  const fx = makeFakeDriver("fx");
  const fxDriver = { ...fx, driver: { ...fx.driver, capabilities: driverCapabilities("fx") } };
  const root = tempDir();

  const layer = engineLayer({
    filename: join(root, "state.sqlite"),
    fakes: makeFakes(),
    drivers: [copilot, fxDriver],
  }).pipe(Layer.provideMerge(ConstellationHarness.layer));

  const composition = attachmentProvider.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layer,
        Layer.succeed(ConstellationOwner)(HOST),
        TransferStorage.layer(join(root, "transfers.sqlite")),
        McpTokens.layer(join(root, "mcp.sqlite")),
        VisualsSettingsStore.file(join(root, "visuals-settings.json"))
      )
    )
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* ConstellationHarness).install("http://127.0.0.1:1", fakeCommands().commands);

      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
      const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;

      const start = (harness: HarnessKind, id: string) =>
        dispatch(
          Command.cases.StartSession.make({
            sessionId: SessionId.make(id),
            workspaceId: workspace.id,
            harness,
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "Hi",
            attachments: [],
          })
        );

      yield* start("copilot", "s-copilot");
      yield* start("fx", "s-fx");
      yield* waitUntil(() => copilot.sessions.length === 1 && fx.sessions.length === 1);

      const toolNames = (driver: typeof fx) =>
        driver.sessions[0]?.options.constellations?.flatMap((a) => a.tools.map((t) => t.name));

      expect(toolNames(copilot)).toContain("plan");
      expect(toolNames(fx)).toContain("visualize");
      expect(toolNames(fx)).not.toContain("plan");
      expect(toolNames(fx)).not.toContain("claim");
    }).pipe(Effect.provide(composition))
  );
});
