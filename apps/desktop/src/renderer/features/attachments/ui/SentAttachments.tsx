/**
 * What a message carried, above its bubble: images as thumbnails in the order
 * attached, each in a box reserved from its stored size, then other files as
 * compact chips. A thumbnail opens the image larger in a dialog.
 */
import { Chip, cn, Dialog, DialogContent, DialogDescription, DialogTitle } from "@polaris/ui";
import { useEffect, useMemo, useState } from "react";
import { formatSize } from "../model.ts";
import { isPreviewable, previewBox } from "../preview.ts";
import { type PreviewTarget, readStaged, usePreview } from "../previews.ts";
import { FullImage, opens, thumbnailOf, ThumbnailView, viewerOf, ViewerView } from "./viewer.ts";

export interface SentAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly hostPath: string;
  readonly width: number | null;
  readonly height: number | null;
}

const Thumbnail = ({
  hostKey,
  attachment,
  count,
  onOpen,
}: {
  readonly hostKey: string;
  readonly attachment: SentAttachment;
  readonly count: number;
  readonly onOpen: () => void;
}) => {
  const box = previewBox(attachment, count);
  const state = usePreview({ hostKey, ...attachment });
  const view = thumbnailOf(state);
  const known = attachment.width !== null && attachment.height !== null;

  const image = (src: string | null, loading: boolean) =>
    src === null ? null : (
      <img
        src={src}
        alt=""
        draggable={false}
        className={cn(
          "size-full transition-opacity duration-200 ease-out",
          known ? "object-contain" : "object-cover",
          loading && "opacity-60"
        )}
      />
    );

  return (
    <button
      type="button"
      onClick={onOpen}
      // Nothing readable to show larger: the viewer would have nothing to say but that.
      disabled={!opens(view)}
      aria-label={opens(view) ? `Open ${attachment.name}` : `${attachment.name}, no preview`}
      title={attachment.name}
      data-testid="sent-image"
      data-state={state.kind}
      style={{ width: box.width, height: box.height }}
      className="rounded-row border-hairline bg-surface-sunken focus-visible:ring-starlight relative shrink-0 cursor-default overflow-hidden border focus-visible:ring-2 focus-visible:outline-none"
    >
      {ThumbnailView.$match(view, {
        Loading: ({ placeholder }) => image(placeholder, true),
        Ready: ({ url }) => image(url, false),
        NoPreview: () => (
          <span className="text-caption text-text-subtle absolute inset-0 grid place-items-center px-2 text-center">
            No preview
          </span>
        ),
      })}
    </button>
  );
};

/** The image at full size, read from the Host while the dialog is open; Unreadable when it can't be. */
const useFull = (target: PreviewTarget): FullImage => {
  const [full, setFull] = useState<FullImage>(FullImage.Reading());

  useEffect(() => {
    let created: string | null = null;
    let live = true;

    void readStaged(target)
      .catch(() => null)
      .then((blob) => {
        if (!live) return;

        if (blob === null) return setFull(FullImage.Unreadable());
        created = URL.createObjectURL(blob);
        setFull(FullImage.Read({ url: created }));
      });

    return () => {
      live = false;
      setFull(FullImage.Reading());

      if (created !== null) URL.revokeObjectURL(created);
    };
  }, [target]);

  return full;
};

const Viewer = ({
  hostKey,
  attachment,
  onClose,
}: {
  readonly hostKey: string;
  readonly attachment: SentAttachment;
  readonly onClose: () => void;
}) => {
  const target = useMemo(() => ({ hostKey, ...attachment }), [hostKey, attachment]);
  const view = viewerOf(useFull(target), usePreview(target));
  const { width, height } = attachment;

  const shown = (src: string) => (
    <img
      src={src}
      alt={attachment.name}
      className="max-h-[78vh] max-w-full object-contain"
      style={width === null ? undefined : { aspectRatio: `${width} / ${height}` }}
    />
  );

  const note = (text: string) => <span className="text-body text-text-subtle">{text}</span>;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        className="w-auto max-w-[min(90vw,1200px)] gap-0 p-0"
        aria-describedby="attachment-viewer-description"
        data-testid="attachment-viewer"
      >
        <div className="flex h-12 items-center gap-3 pr-12 pl-4">
          <DialogTitle className="text-label text-text-strong min-w-0 truncate font-mono">
            {attachment.name}
          </DialogTitle>
          <DialogDescription
            id="attachment-viewer-description"
            className="text-caption text-text-subtle tabular shrink-0"
          >
            {[width === null ? null : `${width} × ${height}`, formatSize(attachment.size)]
              .filter((p) => p !== null)
              .join(" · ")}
          </DialogDescription>
        </div>
        <div className="border-hairline bg-surface-sunken grid min-h-40 min-w-60 place-items-center border-t p-3">
          {ViewerView.$match(view, {
            Loading: () => note("Loading the image…"),
            Preview: ({ url }) => shown(url),
            Full: ({ url }) => shown(url),
            Unreadable: ({ preview }) =>
              preview === null ? (
                note("Couldn't read this image from its Host")
              ) : (
                <div className="grid justify-items-center gap-2">
                  {shown(preview)}
                  {note("Showing the preview: couldn't read this image from its Host")}
                </div>
              ),
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
};

export interface SentAttachmentsProps {
  readonly hostKey: string;
  readonly attachments: ReadonlyArray<SentAttachment>;
}

export const SentAttachments = ({ hostKey, attachments }: SentAttachmentsProps) => {
  const [open, setOpen] = useState<SentAttachment | null>(null);
  const images = attachments.filter(isPreviewable);
  const files = attachments.filter((a) => !isPreviewable(a));

  if (attachments.length === 0) return null;

  return (
    <div className="flex max-w-[340px] flex-col items-end gap-1.5" data-testid="sent-attachments">
      {images.length === 0 ? null : (
        <div className="flex flex-wrap justify-end gap-1.5">
          {images.map((a) => (
            <Thumbnail
              key={a.id}
              hostKey={hostKey}
              attachment={a}
              count={images.length}
              onOpen={() => setOpen(a)}
            />
          ))}
        </div>
      )}
      {files.length === 0 ? null : (
        <div className="flex flex-wrap justify-end gap-1.5">
          {files.map((a) => (
            <Chip
              key={a.id}
              variant="source"
              title={`${a.name} · ${formatSize(a.size)}`}
              data-testid="sent-file"
            >
              <span className="text-micro font-regular max-w-48 truncate font-mono">{a.name}</span>
              <span className="text-micro text-text-subtle tabular">{formatSize(a.size)}</span>
            </Chip>
          ))}
        </div>
      )}
      {open === null ? null : (
        <Viewer hostKey={hostKey} attachment={open} onClose={() => setOpen(null)} />
      )}
    </div>
  );
};
