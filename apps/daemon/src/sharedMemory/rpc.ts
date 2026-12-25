import {
  SHARED_MEMORY_ENABLED_KEY,
  SharedMemoryError,
  SharedMemoryRpcs,
  type SharedMemoryView,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { Rpc } from "effect/rpc";
import { hostSettings, hostSettingsPath } from "../settings/index.ts";
import { hasMemoryOwnerAuthority } from "./ownerApproval.ts";
import { type LessonMutation, type MemoryWriteGuard, SharedMemory } from "./service.ts";

const owner = { kind: "user" } as const;

const storageError = () =>
  new SharedMemoryError({
    reason: "storage",
    message: "Shared memory could not complete this request.",
    fix: "Try again from Settings.",
  });

const forOwner =
  (path: () => string) =>
  <A>(
    { client }: { client: Rpc.ServerClient },
    run: (guard: MemoryWriteGuard) => Effect.Effect<A, SharedMemoryError>
  ) => {
    const verify = () => {
      if (!hasMemoryOwnerAuthority(client.annotations))
        throw new SharedMemoryError({
          reason: "ineligible",
          message: "Only a Desktop App with user access can manage shared memory.",
          fix: "Open Settings from a Desktop App enrolled on this host.",
        });

      if (hostSettings(path()).get(SHARED_MEMORY_ENABLED_KEY).value !== true)
        throw new SharedMemoryError({
          reason: "disabled",
          message: "Shared memory is off on this host.",
          fix: "Turn on shared memory in Settings.",
        });
    };

    return Effect.try({
      try: verify,
      catch: (cause) => (cause instanceof SharedMemoryError ? cause : storageError()),
    }).pipe(
      Effect.andThen(Effect.suspend(() => run((write) => write(verify)))),
      // The transport logs defects with their causes. Never let a storage defect carry lesson text there.
      Effect.catchDefect(() => Effect.fail(storageError()))
    );
  };

const reader = (workspaceId: SharedMemoryView["workspaceId"]) => ({
  ...owner,
  view: { workspaceId },
});

const applied = <A>(result: LessonMutation<A>): Effect.Effect<A, SharedMemoryError> => {
  switch (result.kind) {
    case "applied":
      return Effect.succeed(result.value);
    case "replayed":
    case "fence-required":
    case "approval-required":
      // The owner RPC must return the applied lesson or forget receipt, never an agent snapshot.
      return Effect.fail(
        new SharedMemoryError({
          reason: "conflict",
          message: "This lesson could not be changed.",
          fix: "Reload the lesson before trying again.",
        })
      );
  }
};

export const sharedMemoryRpcHandlersAt = (path: () => string) => {
  const authorize = forOwner(path);

  return SharedMemoryRpcs.toLayer(
    Effect.map(SharedMemory, (memory) => ({
      "memory.search": ({ workspaceId, ...input }, request) =>
        authorize(request, () => memory.search(reader(workspaceId), input)),
      "memory.read": ({ workspaceId, id }, request) =>
        authorize(request, () => memory.read(reader(workspaceId), { id })),
      "memory.preview": ({ workspaceId }, request) =>
        authorize(request, () => memory.brief(reader(workspaceId))),
      "memory.revise": (input, request) =>
        authorize(request, (guard) =>
          memory.revise(owner, input, guard).pipe(Effect.flatMap(applied))
        ),
      "memory.forget": (input, request) =>
        authorize(request, (guard) =>
          memory.forget(owner, input, guard).pipe(Effect.flatMap(applied))
        ),
    }))
  );
};

export const SharedMemoryRpcHandlers = sharedMemoryRpcHandlersAt(hostSettingsPath);
