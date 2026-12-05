/** Exposure's interface (ENG-1091); the implementation loads on first build (`layer.ts`). */
import type { ExposureError, ExposureService, ExposureSnapshot } from "@polaris/protocol";
import { Context, Effect, Layer, type Stream } from "effect";
import type { OriginApprovalRequired } from "../requests/approvals/service.ts";
import type { ProbeAuthor } from "./probe.ts";

export interface ProbeResult {
  /** The Service with this probe's results on its routes. */
  readonly service: ExposureService;
  /** The Origin Approval an agent's probe is held on, if it is. */
  readonly approval: OriginApprovalRequired | null;
}

export class Exposure extends Context.Service<
  Exposure,
  {
    /** The checkout's Services now, with the latest probe of each. */
    readonly snapshot: (
      checkout: string,
      environment?: string
    ) => Effect.Effect<ExposureSnapshot, ExposureError>;
    /** The snapshot now, then again after a scanned file or a probe changes it. */
    readonly watch: (
      checkout: string,
      environment?: string
    ) => Stream.Stream<ExposureSnapshot, ExposureError>;
    /** `environment` is the Requests environment whose `<name>.origin` the probe sends to. */
    readonly probe: (
      checkout: string,
      service: string,
      by: ProbeAuthor,
      environment?: string
    ) => Effect.Effect<ProbeResult, ExposureError>;
  }
>()("polaris/exposure/Exposure") {
  static readonly layer = Layer.unwrap(
    Effect.promise(() => import("./layer.ts")).pipe(Effect.map((m) => m.ExposureLive))
  );
}
