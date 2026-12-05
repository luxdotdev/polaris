/**
 * Exposure is its own chunk, so other modes never carry it; until it loads, the frame shows
 * empty in its place.
 */
import { type ComponentType, Suspense } from "react";
import { TopBar } from "../../../shell/TopBar.tsx";
import { type ModeChunk, modeChunk, useModeChunk } from "../../../shell/modeChunk.ts";

export interface ExposureModeChunk {
  readonly ExposureMode: ComponentType;
}

export const exposureChunk = modeChunk<ExposureModeChunk>(() => import("./ExposureMode.tsx"));

const View = ({ chunk }: { readonly chunk: ModeChunk<ExposureModeChunk> }) => {
  const { ExposureMode: Loaded } = useModeChunk(chunk);

  return <Loaded />;
};

const Waiting = () => (
  <>
    <TopBar />
    <main className="flex min-h-0 flex-1 flex-col" />
  </>
);

export const ExposureMode = () => (
  <Suspense fallback={<Waiting />}>
    <View chunk={exposureChunk} />
  </Suspense>
);
