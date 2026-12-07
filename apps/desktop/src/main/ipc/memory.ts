import type { LiveSession } from "@polaris/client";
import {
  type HostId,
  SHARED_MEMORY_CAPABILITY,
  SHARED_MEMORY_ENABLED_KEY,
  SharedMemoryError,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { MemoryRequestInputs } from "../../shared/memoryContract.ts";
import { HostDirectory } from "../hosts.ts";
import type { Handler } from "./requests.ts";

type HostEpoch = { readonly hostKey: string; readonly hostId: HostId; readonly epoch: number };

type Tagged = { readonly _tag: string; readonly message: string };

// Keep lesson text and search terms out of errors crossing IPC.
const refusal = (error: Tagged): IpcError => ({
  code: Schema.is(SharedMemoryError)(error) ? `memory.${error.reason}` : error._tag,
  message: "The host refused the shared memory request.",
});

const onMemoryHost = <A, E extends Tagged>(
  { hostKey, hostId, epoch }: HostEpoch,
  run: (rpc: LiveSession["client"]) => Effect.Effect<A, E>
) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.mapError(refusal),
    Effect.flatMap((session) => {
      if (session.epoch !== epoch || session.host.hostId !== hostId)
        return Effect.fail<IpcError>({
          code: "NotConnected",
          message: "The host connection changed.",
        });

      if (!session.capabilities.includes(SHARED_MEMORY_CAPABILITY))
        return Effect.fail<IpcError>({
          code: "Unsupported",
          message: "Shared memory needs a newer daemon on this host.",
        });

      return run(session.client).pipe(Effect.mapError(refusal));
    })
  );

const enabledValue = Effect.fnUntraced(function* (entry: { readonly value: unknown }) {
  return yield* Schema.decodeUnknownEffect(Schema.Boolean)(entry.value).pipe(
    Effect.mapError((): IpcError => ({
      code: "InvalidSetting",
      message: "Couldn’t read whether shared memory is on.",
    }))
  );
});

type MemoryHandlers = { readonly [M in keyof typeof MemoryRequestInputs]: Handler<M> };

export const memoryHandlers = {
  "memory.enabled": (host) =>
    onMemoryHost(host, (rpc) => rpc["settings.get"]({ key: SHARED_MEMORY_ENABLED_KEY })).pipe(
      Effect.flatMap(enabledValue)
    ),
  "memory.setEnabled": ({ hostKey, hostId, epoch, enabled }) =>
    onMemoryHost({ hostKey, hostId, epoch }, (rpc) =>
      rpc["settings.set"]({ key: SHARED_MEMORY_ENABLED_KEY, value: enabled })
    ).pipe(Effect.flatMap(enabledValue)),
  "memory.search": ({ hostKey, hostId, epoch, ...input }) =>
    onMemoryHost({ hostKey, hostId, epoch }, (rpc) => rpc["memory.search"](input)),
  "memory.read": ({ hostKey, hostId, epoch, ...input }) =>
    onMemoryHost({ hostKey, hostId, epoch }, (rpc) => rpc["memory.read"](input)),
  "memory.preview": ({ hostKey, hostId, epoch, ...input }) =>
    onMemoryHost({ hostKey, hostId, epoch }, (rpc) => rpc["memory.preview"](input)),
  "memory.revise": ({ hostKey, hostId, epoch, ...input }) =>
    onMemoryHost({ hostKey, hostId, epoch }, (rpc) => rpc["memory.revise"](input)),
  "memory.forget": ({ hostKey, hostId, epoch, ...input }) =>
    onMemoryHost({ hostKey, hostId, epoch }, (rpc) => rpc["memory.forget"](input)),
} satisfies MemoryHandlers;
