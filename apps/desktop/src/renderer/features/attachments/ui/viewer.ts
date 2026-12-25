/**
 * Explicit view state (ADR 0145) for attachments (01-2): what a sent image's thumbnail shows and
 * whether it opens, and what the viewer shows from the file's read, its thumbnail and its Host.
 */
import type { ConnectionState } from "@polaris/protocol";
import type { AwayState } from "@polaris/view-state";
import { Data } from "effect";
import type { PreviewState } from "../previews.ts";
import { StagedRead } from "../viewing.ts";

export type ThumbnailView = Data.TaggedEnum<{
  /** The composer's own stand-in while the preview loads, if this window staged it. */
  Loading: { readonly placeholder: string | null };
  Ready: { readonly url: string };
  /** Nothing readable: the thumbnail says so and doesn't open the viewer. */
  NoPreview: Record<never, never>;
}>;

export const ThumbnailView = Data.taggedEnum<ThumbnailView>();

export const thumbnailOf = (thumb: PreviewState): ThumbnailView => {
  switch (thumb.kind) {
    case "loading":
      return ThumbnailView.Loading({ placeholder: thumb.placeholder });
    case "ready":
      return ThumbnailView.Ready({ url: thumb.url });
    case "failed":
      return ThumbnailView.NoPreview();
  }
};

/** Only a thumbnail that may still show something opens the viewer. */
export const opens = (view: ThumbnailView) => !ThumbnailView.$is("NoPreview")(view);

export type ViewerView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  /** The thumbnail stands in while the full image is read. */
  Preview: { readonly url: string };
  Full: { readonly url: string };
  Text: { readonly text: string; readonly cut: boolean };
  /** A PDF, audio or video, in the Edit view's own viewer. */
  Streamed: Pick<Extract<StagedRead, { _tag: "Streamed" }>, "status">;
  NoPreview: Record<never, never>;
  /** The file can't be read; an image's thumbnail is shown when there is one, and says so. */
  Unreadable: { readonly preview: string | null };
  /** The Host went away before the file was read, or while it was still reading from it. */
  Away: { readonly connection: AwayState; readonly preview: string | null };
}>;

export const ViewerView = Data.taggedEnum<ViewerView>();

/**
 * `thumb` is null for a file with no thumbnail. What was read whole stays up when the Host goes
 * away; whatever still needs the Host says so. A Host this app doesn't know isn't called away.
 */
export const viewerOf = (
  read: StagedRead,
  thumb: PreviewState | null,
  connection: ConnectionState | undefined
): ViewerView => {
  const preview = thumb?.kind === "ready" ? thumb.url : null;

  const fromHost = (view: ViewerView) =>
    connection === undefined || connection === "connected"
      ? view
      : ViewerView.Away({ connection, preview });

  return StagedRead.$match(read, {
    Image: ({ url }) => ViewerView.Full({ url }),
    Text: ({ text, cut }) => ViewerView.Text({ text, cut }),
    NoPreview: () => ViewerView.NoPreview(),
    Streamed: ({ status }) => fromHost(ViewerView.Streamed({ status })),
    Unreadable: () => fromHost(ViewerView.Unreadable({ preview })),
    Reading: () =>
      fromHost(preview === null ? ViewerView.Loading() : ViewerView.Preview({ url: preview })),
  });
};
