/**
 * What each Harness's driver declares, known without loading it: the registry,
 * the engine and the availability probe read these (ENG-196 keeps drivers unloaded).
 */
import { type HarnessKind, type KnownHarnessKind, PermissionMode } from "@polaris/protocol";
import { ANTIGRAVITY, COPILOT, CURSOR, FX, MUSE } from "./acp/harnesses.ts";
import type { HarnessDriver } from "./HarnessDriver.ts";

/** What each driver declares; checked against the loaded drivers in registry.test.ts. */
export const DRIVER_CAPABILITIES = {
  codex: {
    steer: true,
    steerAttachments: true,
    liveCoAttach: true,
    switchModel: true,
    stopBackground: true,
    stopSubagent: true,
    compact: true,
    constellations: true,
    inspector: true,
  },
  claude: {
    steer: true,
    steerAttachments: true,
    recallSteer: true,
    liveCoAttach: false,
    switchModel: true,
    stopBackground: true,
    stopSubagent: true,
    backgroundCommand: true,
    shellCommand: true,
    compact: true,
    constellations: true,
    inspector: true,
  },
  opencode: {
    steer: true,
    steerAttachments: true,
    recallSteer: true,
    liveCoAttach: true,
    switchModel: true,
    compact: true,
    constellations: true,
  },
  antigravity: {
    steer: false,
    liveCoAttach: false,
    switchModel: true,
    constellations: true,
    constellationWorker: ANTIGRAVITY.constellationWorker ?? false,
    refusedModes: ANTIGRAVITY.refusedModes ?? {},
    modeOnArgv: ANTIGRAVITY.processPerSession === true && ANTIGRAVITY.modeOnArgv === true,
  },
  copilot: {
    steer: false,
    liveCoAttach: false,
    switchModel: true,
    constellations: true,
    constellationWorker: COPILOT.constellationWorker ?? false,
    refusedModes: COPILOT.refusedModes ?? {},
    modeOnArgv: COPILOT.processPerSession === true && COPILOT.modeOnArgv === true,
  },
  cursor: {
    steer: false,
    liveCoAttach: false,
    switchModel: true,
    constellations: true,
    constellationWorker: CURSOR.constellationWorker ?? false,
    refusedModes: CURSOR.refusedModes ?? {},
    modeOnArgv: CURSOR.processPerSession === true && CURSOR.modeOnArgv === true,
  },
  fx: {
    steer: false,
    liveCoAttach: false,
    switchModel: true,
    constellations: FX.constellations ?? true,
    constellationWorker: FX.constellationWorker ?? false,
    refusedModes: FX.refusedModes ?? {},
    modeOnArgv: FX.processPerSession === true && FX.modeOnArgv === true,
  },
  muse: {
    steer: false,
    liveCoAttach: false,
    switchModel: true,
    constellations: MUSE.constellations ?? true,
    constellationWorker: MUSE.constellationWorker ?? false,
    refusedModes: MUSE.refusedModes ?? {},
    modeOnArgv: false,
  },
  // It stands in for Codex and Claude only, and serves their Constellation attachments.
  bench: {
    steer: true,
    steerAttachments: true,
    liveCoAttach: true,
    switchModel: true,
    constellations: true,
  },
} as const satisfies Record<KnownHarnessKind | "bench", HarnessDriver["capabilities"]>;

/** What a Harness's driver declares, without loading it; a kind this Daemon doesn't run has none. */
export const driverCapabilities = (kind: HarnessKind): HarnessDriver["capabilities"] =>
  Object.entries(DRIVER_CAPABILITIES).find(([known]) => known === kind)?.[1] ?? {
    steer: false,
    liveCoAttach: false,
    switchModel: false,
  };

/** The permission modes a driver keeps: every one its `refusedModes` doesn't name. */
export const keptModes = (
  capabilities: HarnessDriver["capabilities"]
): ReadonlyArray<PermissionMode> =>
  PermissionMode.literals.filter((mode) => capabilities.refusedModes?.[mode] === undefined);
