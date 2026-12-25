import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { PreviewState } from "../previews.ts";
import { StagedRead } from "../viewing.ts";
import { opens, thumbnailOf, ThumbnailView, viewerOf, ViewerView } from "./viewer.ts";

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

test("a thumbnail opens the viewer exactly when it hasn't already failed to read", () => {
  forEveryCombination({ thumb: THUMBS }, ({ thumb }) => {
    expect(opens(thumbnailOf(thumb))).toBe(thumb.kind !== "failed");
  });
});

const READS: ReadonlyArray<StagedRead> = [
  StagedRead.Reading(),
  StagedRead.Image({ url: "blob:full" }),
  StagedRead.Text({ text: "hello", cut: false }),
  StagedRead.Streamed({ status: { size: 9, mimeType: "application/pdf" } }),
  StagedRead.NoPreview(),
  StagedRead.Unreadable(),
];

/** What each read shows while its Host answers, and whether it still needs that Host. */
const SHOWN = {
  Reading: { tag: "Loading", needsHost: true },
  Image: { tag: "Full", needsHost: false },
  Text: { tag: "Text", needsHost: false },
  Streamed: { tag: "Streamed", needsHost: true },
  NoPreview: { tag: "NoPreview", needsHost: false },
  Unreadable: { tag: "Unreadable", needsHost: true },
} as const;

test("the viewer: what was read stays up without its host, and anything else says it's away", () => {
  forEveryCombination(
    {
      read: READS,
      thumb: [null, ...THUMBS],
      connection: [undefined, "connected", "reconnecting", "offline", "needs-attention"],
    },
    ({ read, thumb, connection }) => {
      const view = viewerOf(read, thumb, connection);
      const { tag, needsHost } = SHOWN[read._tag];
      const away = connection !== undefined && connection !== "connected";
      const ready = thumb?.kind === "ready";

      expect(view._tag).toBe(
        away && needsHost ? "Away" : tag === "Loading" && ready ? "Preview" : tag
      );

      // The thumbnail stands in wherever the image itself can't show.
      if (ViewerView.$is("Unreadable")(view) || ViewerView.$is("Away")(view))
        expect(view.preview).toBe(ready ? "blob:thumb" : null);
    }
  );
});
