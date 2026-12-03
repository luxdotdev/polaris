export interface Size {
  readonly width: number;
  readonly height: number;
}

export const fitScale = (image: Size, pane: Size): number =>
  Math.min(1, pane.width / image.width, pane.height / image.height);

export const zoomScale = (scale: number, factor: number): number =>
  Math.max(0.05, Math.min(32, scale * factor));

export const panLimit = (offset: number, image: number, pane: number): number => {
  const limit = Math.max(0, (image - pane) / 2);

  return Math.max(-limit, Math.min(limit, offset));
};
