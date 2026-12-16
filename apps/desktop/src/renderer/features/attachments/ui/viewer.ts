/**
 * Explicit view state (ADR 0145) for a sent image (01-2): what its thumbnail shows and whether it
 * opens, and what the viewer shows from the full read and the thumbnail together.
 */
import { Data } from "effect";
import type { PreviewState } from "../previews.ts";

/** The full-size read of the staged file: under way, read, or not readable (gone, offline). */
export type FullImage = Data.TaggedEnum<{
  Reading: Record<never, never>;
  Read: { readonly url: string };
  Unreadable: Record<never, never>;
}>;

export const FullImage = Data.taggedEnum<FullImage>();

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
  /** The full image can't be read; the thumbnail is shown when there is one, and says so. */
  Unreadable: { readonly preview: string | null };
}>;

export const ViewerView = Data.taggedEnum<ViewerView>();

export const viewerOf = (full: FullImage, thumb: PreviewState): ViewerView => {
  const preview = thumb.kind === "ready" ? thumb.url : null;

  return FullImage.$match(full, {
    Read: ({ url }) => ViewerView.Full({ url }),
    Unreadable: () => ViewerView.Unreadable({ preview }),
    Reading: () => (preview === null ? ViewerView.Loading() : ViewerView.Preview({ url: preview })),
  });
};
