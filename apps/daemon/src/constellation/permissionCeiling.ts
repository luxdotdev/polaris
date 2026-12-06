import {
  ConstellationFinding,
  type Attempt,
  type HostId,
  type HarnessKind,
  type PermissionMode,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { ConstellationRecord } from "../store/constellation.ts";
import type { ReadModel } from "../store/model.ts";
import { refusal } from "./decision.ts";

export const fxWorkerModeFinding = (
  harness: HarnessKind | undefined,
  ceiling: PermissionMode | null | undefined
) =>
  harness === "fx" && ceiling === "auto-edits"
    ? ConstellationFinding.make({
        code: "E-HARNESS-PERMISSIONS",
        message: "fx has no edits-only mode.",
        fix: "Set the Lead to supervised, auto or full access to dispatch fx workers.",
      })
    : null;

/** `plan` and `supervised` both ask before every edit, so neither is broader than the other. */
const RANK: Record<PermissionMode, number> = {
  plan: 0,
  supervised: 0,
  "auto-edits": 1,
  auto: 2,
  "full-access": 3,
};

/** A worker never runs with a broader permission mode than its Lead; it may only narrow. */
/** A worker builds, so a planning Lead's ceiling starts it supervised (the same rank). */
export const workerMode = (ceiling: PermissionMode | null): PermissionMode =>
  ceiling === null || ceiling === "plan" ? "supervised" : ceiling;

export const exceedsCeiling = (mode: PermissionMode, ceiling: PermissionMode) =>
  RANK[mode] > RANK[ceiling];

/** Placement can finish after the Lead changed modes. Use the owner’s current fold. */
export const checkPlacedWorkerModes = Effect.fnUntraced(function* (
  record: ConstellationRecord | undefined,
  model: ReadModel,
  hostId: HostId,
  attempts: ReadonlyArray<Attempt>
) {
  if (record === undefined || attempts.length === 0) return;
  const ceiling = model.sessions.get(record.graph.leadSessionId)?.session.permissionMode;

  for (const attempt of attempts) {
    const harness =
      attempt.hostId === hostId
        ? (model.sessions.get(attempt.sessionId)?.session.harness ?? attempt.workerHarness)
        : attempt.workerHarness;

    const unsupported = fxWorkerModeFinding(harness, ceiling);

    if (unsupported !== null) return yield* refusal(record, [unsupported]);
  }
});
