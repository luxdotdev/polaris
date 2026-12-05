/**
 * Exposure (ENG-1091; DESIGN.md, Exposure): what anyone can reach without signing in, per
 * Service of the selected Agent Session's checkout. The interface for the shell and its previews.
 */
export { ExposureMode, exposureChunk } from "./ui/LazyExposureMode.tsx";

export { ExposureLayer } from "./data/hooks.tsx";

export { liveExposureApi, type ExposureApi } from "./data/api.ts";
