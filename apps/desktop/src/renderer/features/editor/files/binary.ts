import { polaris } from "../../bridge.ts";
import type { BinaryFile } from "../viewers/index.ts";

const CHUNK_BYTES = 1024 * 1024;

export const binaryFile = (
  metadata: Pick<BinaryFile, "hostKey" | "path" | "size" | "mimeType">
): BinaryFile => {
  const read: BinaryFile["read"] = async (offset, length, signal) => {
    signal?.throwIfAborted();

    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0)
      throw new RangeError("Invalid file range");

    const count = Math.min(length, Math.max(0, metadata.size - offset));

    if (count === 0) return new Uint8Array();

    const result = await polaris().request("files.read", {
      hostKey: metadata.hostKey,
      path: metadata.path,
      offset,
      length: count,
    });

    signal?.throwIfAborted();

    if (!result.ok) throw new Error(result.error.message);

    const content = result.value.content;

    return content.kind === "text" ? new TextEncoder().encode(content.text) : content.bytes;
  };

  return {
    ...metadata,
    read,
    blob: async (signal) => {
      let offset = 0;

      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            signal?.throwIfAborted();

            if (offset >= metadata.size) {
              controller.close();

              return;
            }

            const bytes = await read(offset, Math.min(CHUNK_BYTES, metadata.size - offset), signal);

            if (bytes.length === 0) throw new Error("File changed while reading");
            offset += bytes.length;
            controller.enqueue(bytes);
          } catch (error) {
            controller.error(error);
          }
        },
      });

      const result = await new Response(stream).blob();

      return result.slice(0, result.size, metadata.mimeType);
    },
  };
};
