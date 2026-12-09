/**
 * Terminal output for a Client: `terminal.attachBinary` when the Daemon has
 * `terminal.binary` (raw bytes on the blob channel), else `terminal.attach`
 * (base64 in JSON). Either way the result is the same stream of items.
 */
import type { BlobError, Capability, NotFound, TerminalId } from "@polaris/protocol";
import { Data, Predicate, Stream } from "effect";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type { ClientBlobs, DaemonClient } from "./rpc.ts";

export type TerminalOutput = Data.TaggedEnum<{
  Output: { readonly data: Uint8Array; readonly shellIntegrationNonce?: string };
  Exit: { readonly code: number | null };
}>;

export const TerminalOutput = Data.taggedEnum<TerminalOutput>();

/**
 * Scrollback, then live output; ends after `Exit`. `capabilities` are the
 * Daemon's (a `LiveSession`'s, or `hello`'s): the binary path is used only
 * when they include `terminal.binary`.
 */
export const attachTerminal = (
  connection: {
    readonly client: DaemonClient;
    readonly blobs: ClientBlobs;
    readonly capabilities: ReadonlyArray<Capability>;
  },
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

      return connection.blobs.takeStream(item.blobId, { idleTimeout: false }).pipe(
        Stream.map((data) => {
          const shellIntegrationNonce = nonce;
          nonce = undefined;

          return TerminalOutput.Output(
            shellIntegrationNonce === undefined ? { data } : { data, shellIntegrationNonce }
          );
        })
      );
    })
  );
};
