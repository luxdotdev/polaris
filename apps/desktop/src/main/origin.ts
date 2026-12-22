import { isFrameUrl } from "./frames.ts";

/** Where the packaged renderer's pages load from (`protocol.ts` serves it). */
export const APP_ORIGIN = "app://polaris";

/** A Visualization frame is never trusted, though it is served from the app's origin. */
export const isTrustedUrl = (url: string, devUrl: string | null) =>
  (url.startsWith(`${APP_ORIGIN}/`) && !isFrameUrl(url)) ||
  (devUrl !== null && new URL(url).origin === new URL(devUrl).origin);
