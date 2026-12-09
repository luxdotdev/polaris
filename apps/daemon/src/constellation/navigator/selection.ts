import { type AgentSession, HarnessSelection, type HarnessKind } from "@polaris/protocol";
import { Duration, Effect } from "effect";
import type { Availability } from "../../harness/availability/Availability.ts";
import type { HarnessDriver } from "../../harness/HarnessDriver.ts";
import { driverCapabilities } from "../../harness/capabilities.ts";
import type { HarnessRegistry } from "../../services.ts";
import { constellationRoleFinding } from "../decision.ts";

const compatible = (harness: HarnessKind, navigator: AgentSession) =>
  constellationRoleFinding(harness, "Lead") === null &&
  driverCapabilities(harness).refusedModes?.[navigator.permissionMode] === undefined;

const supportsMode = (driver: HarnessDriver, navigator: AgentSession, model: string | null) =>
  (
    driver.validatePermissionMode?.({
      cwd: navigator.cwd,
      model,
      permissionMode: navigator.permissionMode,
    }) ?? Effect.void
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  );

const differentModel = Effect.fnUntraced(function* (
  driver: HarnessDriver,
  navigator: AgentSession,
  current: string | null
) {
  const models = yield* driver.listModels ?? Effect.succeed([]);

  for (const model of models) {
    if (
      model.gate != null ||
      model.id === "default" ||
      model.id === current ||
      (current === null && model.isDefault)
    )
      continue;

    if (yield* supportsMode(driver, navigator, model.id)) return model.id;
  }

  return null;
});

type Registry = HarnessRegistry["Service"];

const tryHarness = Effect.fnUntraced(function* (
  registry: Registry,
  harness: HarnessKind,
  navigator: AgentSession
) {
  const driver = yield* registry.get(harness);

  if (harness !== navigator.harness) {
    if (yield* supportsMode(driver, navigator, null)) return HarnessSelection.make({ harness });
    const model = yield* differentModel(driver, navigator, null);

    return model === null ? null : HarnessSelection.make({ harness, model });
  }

  const current = navigator.model === "default" ? null : navigator.model;
  const model = yield* differentModel(driver, navigator, current);

  return model === null ? null : HarnessSelection.make({ model });
});

const boundedSelection = (registry: Registry, harness: HarnessKind, navigator: AgentSession) =>
  tryHarness(registry, harness, navigator).pipe(
    Effect.timeoutOrElse({ duration: Duration.seconds(3), orElse: () => Effect.succeed(null) }),
    Effect.orElseSucceed(() => null)
  );

export interface SeatServices {
  readonly availability: Availability["Service"] | undefined;
  readonly registry: Registry | undefined;
}

/** The existing session becomes Navigator; only the fresh Lead's selection may change. */
const selectNavigatorLead = Effect.fnUntraced(function* (
  navigator: AgentSession,
  { availability, registry }: SeatServices
) {
  if (registry === undefined) return null;
  const report = availability === undefined ? null : yield* availability.get("cache-only");

  for (const row of report?.harnesses ?? []) {
    if (
      row.harness === navigator.harness ||
      row.status !== "ready" ||
      !row.permissionModes.includes(navigator.permissionMode) ||
      !compatible(row.harness, navigator)
    )
      continue;

    const selection = yield* boundedSelection(registry, row.harness, navigator);

    if (selection !== null) return selection;
  }

  return compatible(navigator.harness, navigator)
    ? yield* boundedSelection(registry, navigator.harness, navigator)
    : null;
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
