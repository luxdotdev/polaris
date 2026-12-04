import { expect, test } from "bun:test";
import type { SettingValue } from "@polaris/protocol";
import { Deferred, Effect, Stream } from "effect";
import { ClientSettings } from "../../clientSettings/index.ts";
import { WORKER_TOOL_NAMES, fakeCommands, workerBinding } from "../testing.ts";
import { availableConstellationTools } from "./index.ts";

/** The Desktop App's `views` Client Setting (Settings → Views), as it publishes it. */
const views = (visible: ReadonlyArray<string>): SettingValue => ({
  key: "views",
  description: "Top-level views in this Client's title bar.",
  type: { type: "object" },
  default: { preset: "full-stack", visible: [] },
  value: { preset: "minimal", visible },
  overridden: true,
  userOnly: false,
});

const toolNames = () =>
  Effect.promise(() => availableConstellationTools(workerBinding, fakeCommands().commands)).pipe(
    Effect.map((tools) => tools.map((tool) => tool.name))
  );

test("hiding views in a Client never takes their tools from agents", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const relay = yield* ClientSettings;
        const ready = yield* Deferred.make<void>();

        const snapshot = (visible: ReadonlyArray<string>) => ({
          settings: [views(visible)],
          sessionId: workerBinding.sessionId,
          active: true,
        });

        yield* Effect.forkScoped(
          relay
            .connect(1, snapshot(["orchestrate", "edit"]))
            .pipe(
              Stream.runForEach((request) =>
                request === null ? Deferred.succeed(ready, undefined) : Effect.void
              )
            )
        );
        yield* Deferred.await(ready);

        // The Daemon sees Minimal: Data, Traces and Requests are hidden in the Client showing this session.
        expect((yield* relay.get("views", workerBinding.sessionId)).value).toEqual({
          preset: "minimal",
          visible: ["orchestrate", "edit"],
        });
        const minimal = yield* toolNames();

        expect(minimal).toEqual(WORKER_TOOL_NAMES);

        for (const name of ["query", "traces", "send_request"]) expect(minimal).toContain(name);

        yield* relay.publish(1, snapshot(["orchestrate", "review", "edit", "data", "traces"]));
        expect(yield* toolNames()).toEqual(minimal);
      }).pipe(Effect.provide(ClientSettings.layer))
    )
  ));
