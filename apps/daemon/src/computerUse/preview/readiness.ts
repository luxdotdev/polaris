/** Whether this Host can show a live preview: `ComputerUseHost`'s status, as the capture needs it. */
import type { ComputerUseStatus } from "@polaris/protocol";
import { Context, Effect, Layer, Predicate, Stream } from "effect";
import type { ComputerUseHost } from "../host.ts";

type HostStatus = Pick<ComputerUseHost["Service"], "current" | "ensure" | "changes">;

const isReady = (status: ComputerUseStatus) => Predicate.isTagged(status.state, "Ready");

export class PreviewReadiness extends Context.Service<
  PreviewReadiness,
  {
    /** By the Host's last check. */
    readonly current: Effect.Effect<boolean>;
    /** By a new check, whose status the Host's Clients hear too. */
    readonly recheck: Effect.Effect<boolean>;
    /** Completes once a check finds computer use off or not set up. */
    readonly lost: Effect.Effect<void>;
  }
>()("polaris/daemon/computerUse/PreviewReadiness") {
  /** `host` is asked on first need, so a preview nobody has a window for loads nothing else. */
  static readonly layerFrom = (host: Effect.Effect<HostStatus>) =>
    Layer.succeed(PreviewReadiness, {
      current: Effect.flatMap(host, (service) => Effect.map(service.current, isReady)),
      recheck: Effect.flatMap(host, (service) => Effect.map(service.ensure, isReady)),
      lost: Effect.flatMap(host, (service) =>
        service.changes.pipe(
          Stream.filter((status) => !isReady(status)),
          Stream.take(1),
          Stream.runDrain
        )
      ),
    });
}
