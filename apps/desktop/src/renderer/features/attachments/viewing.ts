/**
 * What the attachment viewer reads from the Host where a file is staged: an image whole, the start
 * of a text file, or only its type for a viewer that streams the rest itself (PDF, audio, video).
 */
import { Data } from "effect";
import type { BinaryFile } from "../editor/viewers/index.ts";
import { viewerFor } from "../editor/viewers/index.ts";
import { hasClientCapability, polaris } from "../bridge.ts";
import { readHostImage } from "../host-images/index.ts";
import { isPreviewable } from "./preview.ts";
import type { PreviewTarget } from "./previews.ts";

export interface ViewedFile extends PreviewTarget {
  readonly size: number;
}

/** One read of the staged file: under way, or what it came to. */
export type StagedRead = Data.TaggedEnum<{
  Reading: Record<never, never>;
  /** An image, as an object URL the reader revokes. */
  Image: { readonly url: string };
  /** `cut`: the file goes on past what is shown. */
  Text: { readonly text: string; readonly cut: boolean };
  /** The Edit view's viewer reads it from the Host as it shows it. */
  Streamed: { readonly status: Pick<BinaryFile, "size" | "mimeType"> };
  /** Read, but nothing here can show it. */
  NoPreview: Record<never, never>;
  /** Gone from the Host, or not readable there. */
  Unreadable: Record<never, never>;
}>;

export const StagedRead = Data.taggedEnum<StagedRead>();

/** As much of a text file as is read and shown. */
export const TEXT_HEAD_BYTES = 256 * 1024;

const OFFLINE = new Set(["NotConnected", "UnknownHost"]);

const readRaster = async (file: ViewedFile): Promise<StagedRead> => {
  const image = await readHostImage(file.hostKey, file.hostPath);

  if (image.kind === "ready") return StagedRead.Image({ url: URL.createObjectURL(image.blob) });

  return image.kind === "too-large" ? StagedRead.NoPreview() : StagedRead.Unreadable();
};

/** An image the thumbnails don't cover (an SVG, an icon), as the Edit view's image viewer reads it. */
const readOtherImage = async (file: ViewedFile): Promise<StagedRead> => {
  const read = await polaris().request("images.read", {
    hostKey: file.hostKey,
    path: file.hostPath,
  });

  if (!read.ok)
    return OFFLINE.has(read.error.code) ? StagedRead.Unreadable() : StagedRead.NoPreview();
  const { bytes, mimeType } = read.value;

  return StagedRead.Image({
    url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType })),
  });
};

export const readStagedFile = async (file: ViewedFile): Promise<StagedRead> => {
  if (isPreviewable(file)) return readRaster(file);

  if (!hasClientCapability("localHostRpcs")) return StagedRead.Unreadable();

  const head = await polaris().request("files.read", {
    hostKey: file.hostKey,
    path: file.hostPath,
    offset: 0,
    length: TEXT_HEAD_BYTES,
  });

  if (!head.ok) return StagedRead.Unreadable();
  const { content, mimeType, size } = head.value;

  // The Host's word on the type: the one it was staged with came from the file's name alone.
  switch (viewerFor({ path: file.hostPath, mimeType })) {
    case "image":
      return readOtherImage(file);
    case "pdf":
    case "media":
      return StagedRead.Streamed({ status: { size, mimeType } });

    case "text": {
      // A cut can fall inside a character; streaming leaves that last one out.
      const text =
        content.kind === "text"
          ? content.text
          : new TextDecoder().decode(content.bytes, { stream: true });

      return text.includes("\0")
        ? StagedRead.NoPreview()
        : StagedRead.Text({ text, cut: size > TEXT_HEAD_BYTES });
    }

    case "hex":
      return StagedRead.NoPreview();
  }
};
