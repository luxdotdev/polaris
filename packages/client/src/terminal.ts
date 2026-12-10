/**
 * Terminal output for a Client: `terminal.attachBinary` when the Daemon has
 * `terminal.binary` (raw bytes on the blob channel), else `terminal.attach`
 * (base64 in JSON). Either way the result is the same stream of items.
 */
import type {
  BlobError,
  Capability,
  NotFound,
  TerminalAttachBinary,
  TerminalId,
} from "@polaris/protocol";
import { Data, Predicate, Stream } from "effect";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type { ClientBlobs } from "./rpc.ts";

export type TerminalOutput = Data.TaggedEnum<{
  Output: {
    readonly data: Uint8Array;
    readonly shellIntegrationNonce?: string;
    readonly replayBytes?: number;
  };
  Exit: { readonly code: number | null };
}>;

export const TerminalOutput = Data.taggedEnum<TerminalOutput>();

interface OutputInit {
  data: Uint8Array;
  shellIntegrationNonce?: string;
  replayBytes?: number;
}

type BinaryAttachItem = typeof TerminalAttachBinary.successSchema.success.Type;

export interface TerminalAttachConnection {
  readonly client: {
    readonly "terminal.attach": (input: {
      readonly terminalId: TerminalId;
    }) => Stream.Stream<TerminalOutput, NotFound | RpcClientError>;
    readonly "terminal.attachBinary": (input: {
      readonly terminalId: TerminalId;
    }) => Stream.Stream<BinaryAttachItem, NotFound | RpcClientError>;
  };
  readonly blobs: Pick<ClientBlobs, "takeStream">;
  readonly capabilities: ReadonlyArray<Capability>;
}

/**
 * Scrollback, then live output; ends after `Exit`. `capabilities` are the
 * Daemon's (a `LiveSession`'s, or `hello`'s): the binary path is used only
 * when they include `terminal.binary`.
 */
export const attachTerminal = (
  connection: TerminalAttachConnection,
  terminalId: TerminalId
): Stream.Stream<TerminalOutput, NotFound | RpcClientError | BlobError> => {
  if (!connection.capabilities.includes("terminal.binary")) {
    return connection.client["terminal.attach"]({ terminalId });
  }

  // Sequential: `Exit` is handled only after the output blob has ended, even
  // when its JSON frame overtook the blob's last chunks.
  return connection.client["terminal.attachBinary"]({ terminalId }).pipe(
    Stream.flatMap((item) => {
      if (Predicate.isTagged(item, "Exit")) return Stream.succeed<TerminalOutput>(item);
      let nonce = item.shellIntegrationNonce;
      let replayBytes = item.replayBytes;

      return connection.blobs.takeStream(item.blobId, { idleTimeout: false }).pipe(
        Stream.map((data) => {
          const out: OutputInit = { data };

          if (nonce !== undefined) {
            out.shellIntegrationNonce = nonce;
            nonce = undefined;
          }

          if (replayBytes !== undefined) {
            out.replayBytes = replayBytes;
            replayBytes = undefined;
          }

          return TerminalOutput.Output(out);
        })
      );
    })
  );
};
