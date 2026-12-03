export type Zoom = number | "width" | "page";

export const zoomStep = (scale: number, direction: number) =>
  Math.max(0.25, Math.min(4, Math.round(scale * (direction > 0 ? 1.25 : 0.8) * 100) / 100));

export const fitScale = (
  mode: Zoom,
  width: number,
  height: number,
  pageWidth: number,
  pageHeight: number
) =>
  mode === "width" || mode === "page"
    ? Math.max(
        0.1,
        Math.min((width - 48) / pageWidth, mode === "page" ? (height - 32) / pageHeight : Infinity)
      )
    : mode;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Rejected PDF and file promises are an untyped boundary; expose only Error messages.
export const pdfError = (error: unknown) =>
  error instanceof Error ? error.message : "The PDF data is incomplete or invalid.";

export const matches = (text: string, query: string): number[] => {
  if (!query) return [];
  const source = text.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  const found: number[] = [];

  for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + needle.length))
    found.push(at);

  return found;
};
