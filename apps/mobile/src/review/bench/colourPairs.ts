/** The colour pairs review/bench draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, onFillAnywhere } from "../../theme/pairs.ts";

const DIFF_BENCH = "review/bench/DiffBench.tsx";

export const REVIEW_BENCH_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(DIFF_BENCH, "text", "text", ["textStrong"]),
  ...onFillAnywhere(DIFF_BENCH, "the readout over the diff", "text", ["textStrong"], "raised@e6"),
];
