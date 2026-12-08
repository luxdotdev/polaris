import {
  type AgentSession,
  HarnessSelection,
  type HarnessKind,
  scopeCovers,
} from "@polaris/protocol";
import { Duration, Effect } from "effect";
import type { Availability } from "../../harness/availability/Availability.ts";
import type { HarnessDriver } from "../../harness/HarnessDriver.ts";
import { driverCapabilities } from "../../harness/capabilities.ts";
import type { HarnessRegistry } from "../../services.ts";
import { constellationRoleFinding } from "../decision.ts";

const compatible = (harness: HarnessKind, navigator: AgentSession) =>
  constellationRoleFinding(harness, "Lead") === null &&
  driverCapabilities(harness).refusedModes?.[navigator.permissionMode] === undefined;

const differentModel = Effect.fnUntraced(function* (
  driver: HarnessDriver,
  navigator: AgentSession
) {
  const models = yield* driver.listModels ?? Effect.succeed([]);
  const current = navigator.model === "default" ? null : navigator.model;

  for (const model of models) {
    if (
      model.gate != null ||
      model.id === "default" ||
      model.id === current ||
      (current === null
        ? model.isDefault
        : scopeCovers(model.id, current) || scopeCovers(current, model.id))
    )
      continue;

    const valid = yield* (
      driver.validatePermissionMode?.({
        cwd: navigator.cwd,
        model: model.id,
        permissionMode: navigator.permissionMode,
      }) ?? Effect.void
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    );

    if (valid) return HarnessSelection.make({ model: model.id });
  }

  return null;
});

interface SeatServices {
  readonly availability: Availability["Service"] | undefined;
  readonly registry: HarnessRegistry["Service"] | undefined;
}

/** The existing session becomes Navigator; only the fresh Lead's selection may change. */
const selectNavigatorLead = Effect.fnUntraced(function* (
  navigator: AgentSession,
  { availability, registry }: SeatServices
) {
  const report = availability === undefined ? null : yield* availability.get("cache-only");

  const alternative = report?.harnesses.find(
    (row) =>
      row.harness !== navigator.harness &&
      row.status === "ready" &&
      row.permissionModes.includes(navigator.permissionMode) &&
      compatible(row.harness, navigator)
  );

  if (alternative !== undefined) return HarnessSelection.make({ harness: alternative.harness });

  if (registry === undefined || !compatible(navigator.harness, navigator)) return null;

  return yield* registry.get(navigator.harness).pipe(
    Effect.flatMap((driver) => differentModel(driver, navigator)),
    Effect.timeoutOrElse({ duration: Duration.seconds(3), orElse: () => Effect.succeed(null) }),
    Effect.orElseSucceed(() => null)
  );
});

export const selectLeadSeat = (
  services: SeatServices,
  navigator: AgentSession,
  override: HarnessSelection | null | undefined,
  host: HarnessSelection | null | undefined
) => {
  const selection = override === undefined ? host : override;

  return selection == null ? selectNavigatorLead(navigator, services) : Effect.succeed(selection);
};
