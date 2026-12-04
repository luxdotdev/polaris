/**
 * Vulnerabilities is its own chunk, so other modes never carry it; until it loads, the frame
 * shows empty in its place.
 */
import { type ComponentType, Suspense } from "react";
import { TopBar } from "../../../shell/TopBar.tsx";
import { type ModeChunk, modeChunk, useModeChunk } from "../../../shell/modeChunk.ts";

export interface VulnerabilitiesModeChunk {
  readonly VulnerabilitiesMode: ComponentType;
}

export const vulnerabilitiesChunk = modeChunk<VulnerabilitiesModeChunk>(
  () => import("./VulnerabilitiesMode.tsx")
);

const View = ({ chunk }: { readonly chunk: ModeChunk<VulnerabilitiesModeChunk> }) => {
  const { VulnerabilitiesMode: Loaded } = useModeChunk(chunk);

  return <Loaded />;
};

const Waiting = () => (
  <>
    <TopBar />
    <main className="flex min-h-0 flex-1 flex-col" />
  </>
);

export const VulnerabilitiesMode = () => (
  <Suspense fallback={<Waiting />}>
    <View chunk={vulnerabilitiesChunk} />
  </Suspense>
);
