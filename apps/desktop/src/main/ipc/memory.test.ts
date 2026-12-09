import { expect, test } from "bun:test";
import type { HostConnection, LiveSession } from "@polaris/client";
import {
  type Capability,
  type ForgetLessonInput,
  type ForgottenLesson,
  HostId,
  LessonId,
  LessonRevision,
  type SharedMemoryBrief,
  SharedMemoryError,
  type SharedMemoryView,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Exit, Layer, SubscriptionRef } from "effect";
import type { HostView } from "../../shared/api.ts";
import { HostDirectory, UnknownHost } from "../hosts.ts";
import { memoryHandlers } from "./memory.ts";

const address = { hostKey: "fixture", hostId: HostId.make("fixture-daemon"), epoch: 4 };

interface Rpc {
  readonly "memory.preview"?: (
    input: SharedMemoryView
  ) => Effect.Effect<SharedMemoryBrief, SharedMemoryError>;
  readonly "memory.forget"?: (input: ForgetLessonInput) => Effect.Effect<ForgottenLesson>;
}

const directory = (client: Rpc, capabilities: ReadonlyArray<Capability> = ["shared-memory"]) => {
  // SAFETY: this fake implements only the connection fields and RPCs exercised by these tests.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- fixture does not construct an RPC transport
  const live = {
    client,
    capabilities,
    host: { hostId: address.hostId },
    epoch: address.epoch,
  } as unknown as LiveSession;

  const connection: Partial<HostConnection> = { session: Effect.succeed(live) };

  return Layer.effect(
    HostDirectory,
    Effect.map(SubscriptionRef.make<ReadonlyArray<HostView>>([]), (views) =>
      HostDirectory.of({
        views,
        entry: () => undefined,
        connection: (key) =>
          key === "fixture"
            ? // SAFETY: these handlers use only `session` on the connection.
              Effect.succeed(connection as HostConnection)
            : Effect.fail(new UnknownHost(key)),
        add: () => Effect.void,
        remove: () => Effect.void,
      })
    )
  );
};

const run = <A, E>(
  effect: Effect.Effect<A, E, HostDirectory>,
  client: Rpc,
  capabilities?: ReadonlyArray<Capability>
) => Effect.runPromiseExit(effect.pipe(Effect.provide(directory(client, capabilities))));

test("memory preview forwards the selected Workspace without changing the Markdown", async () => {
  const markdown = "# MEMORY.md\n\n- Fixture note.\n";
  const workspaceId = WorkspaceId.make("ledger");

  const result = await run(memoryHandlers["memory.preview"]({ ...address, workspaceId }), {
    "memory.preview": (input) =>
      Effect.succeed({ markdown: input.workspaceId === workspaceId ? markdown : "wrong scope" }),
  });

  expect(result).toEqual(Exit.succeed({ markdown }));
});

test.each([
  { ...address, epoch: 3 },
  { ...address, hostId: HostId.make("replacement-daemon") },
])("forget cannot reach a replacement connection (%#)", async (target) => {
  const id = LessonId.make("L-18");

  const result = await run(
    memoryHandlers["memory.forget"]({ ...target, id, expectedRevision: LessonRevision.make(2) }),
    {
      "memory.forget": () => Effect.die("forget reached the wrong connection"),
    }
  );

  expect(result).toEqual(
    Exit.fail({ code: "NotConnected", message: "The host connection changed." })
  );
});

test("older Daemons never receive a preview request", async () => {
  const result = await run(
    memoryHandlers["memory.preview"]({ ...address, workspaceId: null }),
    {},
    ["settings"]
  );

  expect(result).toEqual(
    Exit.fail({ code: "Unsupported", message: "Shared memory needs a newer daemon on this host." })
  );
});

test("memory refusals expose the recovery code but not the Daemon's supplied text", async () => {
  const result = await run(memoryHandlers["memory.preview"]({ ...address, workspaceId: null }), {
    "memory.preview": () =>
      Effect.fail(
        new SharedMemoryError({
          reason: "storage",
          message: "private fixture text",
          fix: "private fixture path",
        })
      ),
  });

  expect(result).toEqual(
    Exit.fail({ code: "memory.storage", message: "The host refused the shared memory request." })
  );
});
