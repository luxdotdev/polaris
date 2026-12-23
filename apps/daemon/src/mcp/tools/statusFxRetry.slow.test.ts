import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ConstellationCommand } from "@polaris/protocol";
import { Clock, Effect, Layer, Schema } from "effect";
import { setup, signal, WORKER } from "../../constellation/delivery/testing.ts";
import { newTurn } from "../../constellation/delivery/turns.ts";
import { ConstellationOwner, ConstellationRuntime } from "../../constellation/runtime.ts";
import { Constellations } from "../../constellation/service.ts";
import { CID, HOST, LEAD, draft } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { engineLayer, makeFakeDriver, makeFakes, waitFor } from "../../engine/testing.ts";
import { makeAcpDriver } from "../../harness/acp/AcpDriver.ts";
import { FX } from "../../harness/acp/harnesses.ts";
import { fxProviderFailure, retryClock } from "../../harness/acp/testing/fxFailure.ts";
import { fakeBinary } from "../../harness/acp/testing/harness.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { McpTokens } from "../tokens.ts";

const withMcp = (root: string) =>
  Constellations.layer.pipe(
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(
      Layer.succeed(ConstellationRuntime)({
        prepare: (_binding, command) =>
          Effect.succeed({
            attempts: ConstellationCommand.guards.Dispatch(command) ? [draft()] : [],
            newLeadSessionId: null,
            claimProbe: null,
            recordedChecks: [],
          }),
        afterCommit: () => Effect.void,
        resumeWorking: () => Effect.void,
      })
    ),
    Layer.provideMerge(McpTokens.layer(join(root, "tokens.sqlite")))
  );

const decodeContent = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ text: Schema.String }))
);

const reviewStatus = (origin: string, token: string) =>
  Effect.promise(async () => {
    const client = new Client({ name: "fx-status-test", version: "1" });

    try {
      // SAFETY: SDK optional sessionId differs only under exactOptionalPropertyTypes.
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
      );
      const result = await client.callTool({ name: "status", arguments: { task: "A" } });
      expect(result.isError).toBeFalsy();

      return decodeContent(result.content)
        .map(({ text }) => text)
        .join("\n");
    } finally {
      await client.close();
    }
  });

test("the Constellation status Attempt line counts a committed fake-ACP retry", async () => {
  const fake = fakeBinary({ fxJournal: true, prompts: [fxProviderFailure, { steps: [] }] });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({
            harness: { ...FX, configDir: () => join(fake.dir, "fx") },
            binaryPath: () => fake.binary,
            bridgeDir: join(fake.dir, "bridge"),
          });

          const clock = yield* retryClock((ms) => (ms === 15_000 ? Effect.void : undefined));

          const layer = withMcp(fake.dir).pipe(
            Layer.provideMerge(
              engineLayer({
                filename: join(fake.dir, "state.sqlite"),
                fakes: makeFakes(),
                drivers: [
                  {
                    ...makeFakeDriver("fx"),
                    driver: {
                      ...driver,
                      open: (options) =>
                        Effect.map(driver.open(options), (session) => ({
                          ...session,
                          sendTurn: (input, delivery) =>
                            session
                              .sendTurn(input, delivery)
                              .pipe(Effect.provideService(Clock.Clock, clock)),
                        })),
                    },
                  },
                ],
              })
            )
          );

          yield* Effect.gen(function* () {
            yield* setup(undefined, "fx");
            const engine = yield* Engine;
            const store = yield* EventStore;
            const session = (yield* store.model).sessions.get(WORKER)?.session;

            if (session === undefined) throw new Error("Worker session not prepared");
            const turn = newTurn(session, "Work", new Date().toISOString(), "a1:start");

            yield* signal(WORKER, { type: "turn.send", turn });
            yield* engine.runCommittedTurn(turn, turn.prompt);

            const committed = (state: ReadModel) =>
              state.sessions.get(WORKER)?.turns.find(({ id }) => id === turn.id);

            const model = yield* waitFor(
              (state) => committed(state)?.endedAt != null,
              15_000,
              `fake ACP Turn ${turn.id} to end in ${WORKER}`
            );

            expect(committed(model)?.status).toBe("completed");

            const { origin } = yield* mcpHttp(yield* Constellations);

            const token = yield* (yield* McpTokens).issue(
              McpBinding.cases.Lead.make({ sessionId: LEAD, constellationId: CID })
            );

            const status = yield* reviewStatus(origin, token);
            expect(status).toMatch(
              /^ {2}a1 · attempt revision \d+ .* · retried 1× after provider error$/m
            );
          }).pipe(Effect.provide(layer));
        })
      )
    );
  } finally {
    fake.remove();
  }
}, 60_000);
