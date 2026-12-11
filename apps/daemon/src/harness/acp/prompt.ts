/** A Turn's prompt as ACP content blocks: the text, then each attachment. */
import type { Attachment } from "@polaris/protocol";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import type { HarnessError } from "../HarnessDriver.ts";
import { AgentDisconnected } from "./AgentConnection.ts";
import type * as P from "./protocol.ts";

/** Lost transport is reported by Exited; it cannot attest that the agent finished the Turn. */
export const promptFailure = (error: HarnessError) =>
  error instanceof AgentDisconnected ? null : { status: "failed" as const, error: error.message };

/** A larger image goes as a link: one JSON-RPC line would carry it base64-encoded. */
export const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024;

const link = (a: Attachment): P.PromptBlock => ({
  type: "resource_link",
  uri: pathToFileURL(a.hostPath).href,
  name: a.name,
  mimeType: a.mimeType,
  size: a.size,
});

/** The staged file inline; a file that can't be read is left as its link. */
const image = (a: Attachment): Effect.Effect<P.PromptBlock> =>
  Effect.tryPromise(() => readFile(a.hostPath)).pipe(
    Effect.map((bytes): P.PromptBlock => ({
      type: "image",
      data: bytes.toString("base64"),
      mimeType: a.mimeType,
      uri: pathToFileURL(a.hostPath).href,
    })),
    Effect.catch(() => Effect.succeed(link(a)))
  );

/**
 * Text, then each attachment: an image inline when the agent takes them
 * (`promptCapabilities.image`), anything else as a link to its staged file.
 */
export const promptBlocks = (
  prompt: string,
  attachments: ReadonlyArray<Attachment>,
  images: boolean
): Effect.Effect<Array<P.PromptBlock>> =>
  Effect.forEach(attachments, (a) =>
    images && a.mimeType.startsWith("image/") && a.size <= MAX_INLINE_IMAGE_BYTES
      ? image(a)
      : Effect.succeed(link(a))
  ).pipe(Effect.map((blocks) => [{ type: "text", text: prompt }, ...blocks]));
