import { describe, expect, test } from "bun:test";
import { BlobId, TerminalAttachBinary, TerminalId } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { attachTerminal, TerminalOutput } from "./terminal.ts";

const BinaryItem = TerminalAttachBinary.successSchema.success;

const encode = (text: string) => new TextEncoder().encode(text);

type Connection = Parameters<typeof attachTerminal>[0];

const binaryConnection = (
  items: ReadonlyArray<typeof BinaryItem.Type>,
  chunks: ReadonlyArray<Uint8Array>
): Connection => ({
  capabilities: ["terminal.binary"],
  client: {
    "terminal.attach": () => Stream.die("binary capability should use terminal.attachBinary"),
    "terminal.attachBinary": () => Stream.fromIterable(items),
  },
  blobs: { takeStream: () => Stream.fromIterable(chunks) },
});

describe("attachTerminal", () => {
  test("forwards replayBytes and nonce on only the first binary output chunk", async () => {
    const blobId = BlobId.make("blob-1");
    const nonce = "0123456789abcdef0123456789abcdef";

    const items = await Effect.runPromise(
      attachTerminal(
        binaryConnection(
          [
            BinaryItem.cases.Output.make({
              blobId,
              shellIntegrationNonce: nonce,
              replayBytes: 12,
            }),
            BinaryItem.cases.Exit.make({ code: 0 }),
          ],
          [encode("chunk1"), encode("chunk2"), encode("live")]
        ),
        TerminalId.make("t-1")
      ).pipe(Stream.runCollect)
    );

    expect(items).toEqual([
      TerminalOutput.Output({
        data: encode("chunk1"),
        shellIntegrationNonce: nonce,
        replayBytes: 12,
      }),
      TerminalOutput.Output({ data: encode("chunk2") }),
      TerminalOutput.Output({ data: encode("live") }),
      TerminalOutput.Exit({ code: 0 }),
    ]);
  });

  test("omits replayBytes when an older Daemon does not send it", async () => {
    const blobId = BlobId.make("blob-2");
    const nonce = "0123456789abcdef0123456789abcdef";

    const items = await Effect.runPromise(
      attachTerminal(
        binaryConnection(
          [
            BinaryItem.cases.Output.make({ blobId, shellIntegrationNonce: nonce }),
            BinaryItem.cases.Exit.make({ code: 0 }),
          ],
          [encode("legacy")]
        ),
        TerminalId.make("t-2")
      ).pipe(Stream.runCollect)
    );

    expect(items).toEqual([
      TerminalOutput.Output({ data: encode("legacy"), shellIntegrationNonce: nonce }),
      TerminalOutput.Exit({ code: 0 }),
    ]);
  });
});
