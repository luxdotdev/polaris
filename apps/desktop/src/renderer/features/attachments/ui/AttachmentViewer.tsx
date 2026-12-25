/**
 * One attachment, opened from a sent message's thumbnail or from its chip in the composer: images
 * at full size, text, PDFs, audio and video as the Edit view shows them, and for anything else its
 * name, type and size. Read from the Host where the file is staged.
 */
import type { ConnectionState } from "@polaris/protocol";
import {
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  PaperclipIcon,
  PixelFailedIcon,
  PlugIcon,
} from "@polaris/ui";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";
import { BinaryViewer } from "../../editor/viewers/BinaryViewer.tsx";
import { useHost } from "../../session/hooks.ts";
import { fileKind, formatSize } from "../model.ts";
import { isPreviewable } from "../preview.ts";
import { usePreview } from "../previews.ts";
import { readStagedFile, StagedRead, TEXT_HEAD_BYTES, type ViewedFile } from "../viewing.ts";
import { viewerOf, ViewerView } from "./viewer.ts";

export interface ViewedAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly hostPath: string;
  readonly width: number | null;
  readonly height: number | null;
}

/** What reading it again can't improve: it stays through a lost connection. */
const settled = (read: StagedRead) =>
  !StagedRead.$is("Reading")(read) && !StagedRead.$is("Unreadable")(read);

/** The file, read once its Host is there; a read the connection cut short starts again with it. */
const useStagedRead = (file: ViewedFile, connection: ConnectionState | undefined) => {
  const [read, setRead] = useState<StagedRead>(StagedRead.Reading());
  const wanted = !settled(read) && (connection === undefined || connection === "connected");

  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;

    void readStagedFile(file)
      .catch(() => StagedRead.Unreadable())
      .then((next) => {
        if (live) setRead(next);
        else if (StagedRead.$is("Image")(next)) URL.revokeObjectURL(next.url);
      });

    return () => {
      live = false;
      setRead((now) => (StagedRead.$is("Unreadable")(now) ? StagedRead.Reading() : now));
    };
  }, [file, wanted]);

  useEffect(
    () => () => {
      if (StagedRead.$is("Image")(read)) URL.revokeObjectURL(read.url);
    },
    [read]
  );

  return { read, undecodable: () => setRead(StagedRead.NoPreview()) };
};

const awayTitle = (connection: Exclude<ConnectionState, "connected">, host: string) =>
  ({
    reconnecting: `Reconnecting to ${host}…`,
    offline: `${host} is offline`,
    "needs-attention": `${host} needs attention`,
  })[connection];

/** Its size on screen before its bytes arrive, so the thumbnail and the full image share one box. */
const imageBox = ({ width, height }: ViewedAttachment): CSSProperties | undefined =>
  width === null || height === null || width <= 0 || height <= 0
    ? undefined
    : {
        aspectRatio: `${width} / ${height}`,
        width: `min(${width}px, calc(90vw - 26px), calc(78vh * ${width / height}))`,
      };

const Note = ({
  icon,
  title,
  fact,
}: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly fact?: string;
}) => (
  <div role="status" className="grid justify-items-center gap-1 px-6 py-8 text-center">
    {icon === undefined ? null : <span className="text-text-subtle mb-1.5">{icon}</span>}
    <p className="text-body text-text-default">{title}</p>
    {fact === undefined ? null : <p className="text-caption text-text-subtle">{fact}</p>}
  </div>
);

const TextFile = ({
  name,
  text,
  cut,
}: {
  readonly name: string;
  readonly text: string;
  readonly cut: boolean;
}) =>
  text === "" ? (
    <Note title="This file is empty" />
  ) : (
    <div className="flex max-h-[78vh] w-[min(90vw,860px)] flex-col self-stretch">
      <pre
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region needs focus for the arrow keys.
        tabIndex={0}
        role="region"
        aria-label={name}
        className="text-caption text-text-default focus-visible:ring-starlight min-h-0 flex-1 overflow-auto p-4 font-mono break-words whitespace-pre-wrap select-text focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
      >
        {text}
      </pre>
      {cut ? (
        <p className="border-hairline text-caption text-text-subtle shrink-0 border-t px-4 py-2">
          Showing the first {formatSize(TEXT_HEAD_BYTES)}
        </p>
      ) : null}
    </div>
  );

export interface AttachmentViewerProps {
  readonly hostKey: string;
  readonly attachment: ViewedAttachment;
  readonly onClose: () => void;
  /** Puts focus back where the viewer was opened from; the dialog has no trigger of its own. */
  readonly returnFocus: () => void;
}

export const AttachmentViewer = ({
  hostKey,
  attachment,
  onClose,
  returnFocus,
}: AttachmentViewerProps) => {
  const { id, name, mimeType, size, hostPath, width, height } = attachment;
  const host = useHost(hostKey);
  const connection = host?.status.state;

  const file = useMemo(
    () => ({ hostKey, id, hostPath, mimeType, size }),
    [hostKey, id, hostPath, mimeType, size]
  );

  const image = isPreviewable(attachment);
  const thumb = usePreview(file, image);
  const { read, undecodable } = useStagedRead(file, connection);
  const view = viewerOf(read, image ? thumb : null, connection);
  const noun = image ? "image" : "file";

  const shown = (src: string, dimmed = false) => (
    <img
      src={src}
      alt={name}
      onError={undecodable}
      className={cn(
        "max-h-[78vh] max-w-full object-contain",
        dimmed && "opacity-(--opacity-dimmed)"
      )}
      style={imageBox(attachment)}
    />
  );

  const facts = [
    image ? null : fileKind(name),
    width === null || height === null ? null : `${width} × ${height}`,
    formatSize(size),
  ];

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        showClose
        className="w-max max-w-[90vw]"
        data-testid="attachment-viewer"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        {/* No width of its own: a long name truncates to the file under it. */}
        <div className="flex h-12 w-0 min-w-full items-center gap-3 pr-12 pl-4">
          <DialogTitle
            title={name}
            className="text-label text-text-strong min-w-0 truncate font-mono"
          >
            {name}
          </DialogTitle>
          <DialogDescription className="text-caption text-text-subtle tabular shrink-0">
            {facts.filter((fact) => fact !== null).join(" · ")}
          </DialogDescription>
        </div>
        <div className="border-hairline bg-surface-sunken grid min-h-40 min-w-[min(420px,90vw)] place-items-center border-t">
          {ViewerView.$match(view, {
            Loading: () => <Note title={`Opening the ${noun}…`} />,
            Preview: ({ url }) => <div className="p-3">{shown(url)}</div>,
            Full: ({ url }) => <div className="p-3">{shown(url)}</div>,
            Text: ({ text, cut }) => <TextFile name={name} text={text} cut={cut} />,
            Streamed: ({ status }) => (
              <div
                className={cn(
                  "flex w-[min(90vw,960px)] flex-col",
                  status.mimeType.startsWith("audio/") ? "h-40 max-w-[560px]" : "h-[78vh]"
                )}
              >
                <BinaryViewer
                  hostKey={hostKey}
                  path={hostPath}
                  status={status}
                  onClose={onClose}
                  closeLabel="Close"
                />
              </div>
            ),
            NoPreview: () => (
              <Note
                icon={<PaperclipIcon size={20} />}
                title="No preview for this file"
                fact="The agent still gets it with your message"
              />
            ),
            Unreadable: ({ preview }) =>
              preview === null ? (
                <Note
                  icon={<PixelFailedIcon size={20} />}
                  title={`Couldn't read this ${noun} from its host`}
                />
              ) : (
                <div className="grid justify-items-center p-3 pb-0">
                  {shown(preview)}
                  <Note title="Showing the preview: couldn't read this image from its host" />
                </div>
              ),
            Away: ({ connection: state, preview }) => (
              <div className="grid justify-items-center">
                {preview === null ? null : <div className="p-3 pb-0">{shown(preview, true)}</div>}
                <Note
                  icon={preview === null ? <PlugIcon size={20} /> : undefined}
                  title={awayTitle(state, host?.label ?? "this host")}
                  fact={`The ${noun} opens once the host is connected again`}
                />
              </div>
            ),
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
};
