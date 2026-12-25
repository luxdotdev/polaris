export type ViewerKind = "text" | "image" | "pdf" | "media" | "hex";

export const viewerFor = ({
  mimeType,
}: {
  readonly path: string;
  readonly mimeType: string;
}): ViewerKind => {
  const mime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (mime.startsWith("image/")) return "image";

  if (mime === "application/pdf") return "pdf";

  if (mime.startsWith("audio/") || mime.startsWith("video/")) return "media";

  if (
    mime.startsWith("text/") ||
    /^application\/(json|xml|yaml|toml|x-sh|javascript)$/.test(mime) ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  )
    return "text";

  return "hex";
};

export interface BinaryFile {
  readonly hostKey: string;
  readonly path: string;
  readonly size: number;
  readonly mimeType: string;
  /** Exact byte range, clamped to EOF; cancellation stops further chunks after an in-flight IPC settles. */
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
  /** Assembles the Blob with bounded sequential reads; viewers enforce their own whole-file limit first. */
  blob(signal?: AbortSignal): Promise<Blob>;
}

export interface ViewerProps {
  readonly file: BinaryFile;
  readonly onClose: () => void;
  /** What closing it closes: the Editor's tab unless a dialog holds it. */
  readonly closeLabel?: string;
}
