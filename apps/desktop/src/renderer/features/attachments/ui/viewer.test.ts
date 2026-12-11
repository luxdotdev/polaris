import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { PreviewState } from "../previews.ts";
import { FullImage, opens, thumbnailOf, ThumbnailView, viewerOf, ViewerView } from "./viewer.ts";

/** Each thumbnail state, with what its thumbnail shows. */
const THUMB_VIEWS: ReadonlyArray<readonly [PreviewState, ThumbnailView]> = [
  [{ kind: "loading", placeholder: null }, ThumbnailView.Loading({ placeholder: null })],
  [
    { kind: "loading", placeholder: "blob:stand-in" },
    ThumbnailView.Loading({ placeholder: "blob:stand-in" }),
  ],
  [{ kind: "ready", url: "blob:thumb" }, ThumbnailView.Ready({ url: "blob:thumb" })],
  [{ kind: "failed" }, ThumbnailView.NoPreview()],
];

const THUMBS = THUMB_VIEWS.map(([thumb]) => thumb);

test("a thumbnail shows its own state: the stand-in while loading, the preview once ready", () => {
  for (const [thumb, view] of THUMB_VIEWS) expect(thumbnailOf(thumb)).toEqual(view);
});

const FULLS = [FullImage.Reading(), FullImage.Read({ url: "blob:full" }), FullImage.Unreadable()];

test("a thumbnail opens the viewer exactly when it hasn't already failed to read", () => {
  forEveryCombination({ thumb: THUMBS }, ({ thumb }) => {
    expect(opens(thumbnailOf(thumb))).toBe(thumb.kind !== "failed");
  });
});

test("the viewer: loading only while nothing is read, and an unreadable image is always said", () => {
  forEveryCombination({ full: FULLS, thumb: THUMBS }, ({ full, thumb }) => {
    const view = viewerOf(full, thumb);

    // Loading exactly when the full read is under way and no thumbnail can stand in.
    const reading = FullImage.$is("Reading")(full);
    const read = FullImage.$is("Read")(full);

    expect(ViewerView.$is("Loading")(view)).toBe(reading && thumb.kind !== "ready");
    // An unreadable full image is never shown as loading, nor as a plain picture.
    expect(ViewerView.$is("Unreadable")(view)).toBe(FullImage.$is("Unreadable")(full));

    // The thumbnail is shown exactly when it's ready and the full image isn't.
    const showsThumb =
      (ViewerView.$is("Preview")(view) && view.url === "blob:thumb") ||
      (ViewerView.$is("Unreadable")(view) && view.preview === "blob:thumb");

    expect(showsThumb).toBe(!read && thumb.kind === "ready");
    expect(ViewerView.$is("Full")(view)).toBe(read);
  });
});
