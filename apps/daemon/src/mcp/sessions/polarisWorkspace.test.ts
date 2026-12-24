/** The user's Polaris Workspace decides both agent gates, Self-Traces and Daemon self-profiling (ENG-1402). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, Workspace, WorkspaceId } from "@polaris/protocol";
import { Effect, Exit, Layer, Stream } from "effect";
import { DeveloperModeControl, developerModeLayer } from "../../developerMode/live.ts";
import { DeveloperModeState } from "../../developerMode/service.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { Profiles } from "../../traces/profiles/index.ts";
import { TEST_SESSION, TEST_WORKSPACE, withTraceFixture } from "../../traces/testing.ts";
import { sessionProfileTools } from "./profiles.ts";
import { sessionTraceTools } from "./traces.ts";

const OTHER = WorkspaceId.make("other");

const registered = (id: WorkspaceId, registeredAt: string) =>
  DomainEvent.cases.WorkspaceRegistered.make({
    workspace: Workspace.make({
      id,
      path: `/${id}`,
      name: id,
      isGitRepo: true,
      worktreeRoot: `/${id}.worktrees`,
      hidden: false,
      registeredAt,
    }),
  });

test("off, or another Workspace chosen, closes both gates to a Workspace that names Polaris's remote", () =>
  withTraceFixture(async (f) => {
    const layer = developerModeLayer({
      file: join(f.root, "developer-mode.json"),
      fromSource: true,
      // Every repository claims the remote; the session's was registered first.
      isPolaris: () => Promise.resolve(true),
    }).pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")));

    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const state = yield* DeveloperModeState;
        const control = yield* DeveloperModeControl;

        // SAFETY: `selfGate` reads the session and Developer Mode, never the stored profiles.
        const profiles = {} as Profiles["Service"];
        const profile = sessionProfileTools(profiles, f.sessions, f.store, state.current);
        const trace = sessionTraceTools(f.store, f.runtime, f.sessions, undefined, state.current);

        const gates = Effect.gen(function* () {
          const traces = yield* Effect.exit(trace.context(TEST_SESSION, { scope: "self" }));

          const self = yield* Effect.exit(
            profile.selfGate?.(TEST_SESSION) ?? Effect.die("no self-profiling gate")
          );

          return { traces: Exit.isSuccess(traces), profile: Exit.isSuccess(self) };
        });

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              registered(TEST_WORKSPACE, "2026-01-01T00:00:00Z"),
              registered(OTHER, "2026-01-02T00:00:00Z"),
            ]),
        });
        yield* state.changes.pipe(
          Stream.filter((mode) => mode.polarisWorkspaceId === TEST_WORKSPACE),
          Stream.runHead
        );

        const byRemote = yield* gates;
        yield* control.turnWorkspaceOff;
        const off = yield* gates;
        yield* control.setWorkspace(OTHER);
        const another = yield* gates;
        yield* control.setWorkspace(TEST_WORKSPACE);

        return { byRemote, off, another, chosen: yield* gates };
      }).pipe(Effect.provide(layer), Effect.scoped)
    );

    expect(seen).toEqual({
      byRemote: { traces: true, profile: true },
      off: { traces: false, profile: false },
      another: { traces: false, profile: false },
      chosen: { traces: true, profile: true },
    });
  }));
