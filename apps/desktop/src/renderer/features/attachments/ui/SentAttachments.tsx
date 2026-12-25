/**
 * What a message carried, above its bubble: images as thumbnails in the order
 * attached, each in a box reserved from its stored size, then other files as
 * compact chips. A thumbnail opens the image larger in a dialog.
 */
import { Chip, cn } from "@polaris/ui";
import { useRef, useState } from "react";
import { formatSize } from "../model.ts";
import { isPreviewable, previewBox } from "../preview.ts";
import { usePreview } from "../previews.ts";
import { AttachmentViewer, type ViewedAttachment } from "./AttachmentViewer.tsx";
import { opens, thumbnailOf, ThumbnailView } from "./viewer.ts";

export type SentAttachment = ViewedAttachment;

const Thumbnail = ({
  hostKey,
  attachment,
  count,
  onOpen,
}: {
  readonly hostKey: string;
  readonly attachment: SentAttachment;
  readonly count: number;
  readonly onOpen: (from: HTMLElement) => void;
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
      onClick={(event) => onOpen(event.currentTarget)}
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

export interface SentAttachmentsProps {
  readonly hostKey: string;
  readonly attachments: ReadonlyArray<SentAttachment>;
}

export const SentAttachments = ({ hostKey, attachments }: SentAttachmentsProps) => {
  const [open, setOpen] = useState<SentAttachment | null>(null);
  const opener = useRef<HTMLElement | null>(null);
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
              onOpen={(from) => {
                opener.current = from;
                setOpen(a);
              }}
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
        <AttachmentViewer
          hostKey={hostKey}
          attachment={open}
          onClose={() => setOpen(null)}
          returnFocus={() => opener.current?.focus()}
        />
      )}
    </div>
  );
};
