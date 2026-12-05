import { ExposureRpcs, Unsupported } from "@polaris/protocol";
import { Effect, Stream } from "effect";

/** Fallbacks for a server without `lazyExposureHandlers` (tests); `polaris serve` mounts the real ones. */
export const exposureDefaults = ExposureRpcs.toLayer({
  "exposure.watch": () => Stream.fail(new Unsupported({ capability: "exposure" })),
  "exposure.probe": () => Effect.fail(new Unsupported({ capability: "exposure" })),
});
