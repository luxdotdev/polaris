/**
 * What the New schedule page saves: the composer's message, the time it set, and the New
 * session page's start choices as a Schedule's target (ADR 0145: a new session each firing).
 */
import {
  type HarnessKind,
  type PermissionMode,
  type Schedule,
  type ScheduleChangeInput,
  type ScheduleCreateInput,
  type ScheduleId,
  SchedulePlacement,
  ScheduleTarget,
  type WorkspaceId,
} from "@polaris/protocol";
import { Match } from "effect";
import { withDaybreak } from "../../harness/model/daybreak.ts";
import type { PlacementChoice } from "../../session/model/newSession.ts";
import type { ScheduleWhen } from "./when.ts";

/** A new Worktree's branch is named at each firing, so only its base is kept. */
export const schedulePlacement = (choice: PlacementChoice): SchedulePlacement =>
  Match.value(choice).pipe(
    Match.discriminatorsExhaustive("kind")({
      "in-place": (): SchedulePlacement => SchedulePlacement.cases.InPlace.make({}),
      "new-worktree": ({ base }): SchedulePlacement =>
        SchedulePlacement.cases.NewWorktree.make({ baseRef: base }),
      existing: ({ path }): SchedulePlacement =>
        SchedulePlacement.cases.ExistingWorktree.make({ path }),
    })
  );

/** A saved placement as the where line's menu shows it. */
export const placementChoice = (placement: SchedulePlacement): PlacementChoice =>
  Match.valueTags(placement, {
    InPlace: (): PlacementChoice => ({ kind: "in-place" }),
    NewWorktree: ({ baseRef }): PlacementChoice => ({
      kind: "new-worktree",
      branch: "",
      base: baseRef,
    }),
    ExistingWorktree: ({ path }): PlacementChoice => ({ kind: "existing", path, branch: null }),
  });

export interface ScheduleDraft {
  readonly message: string;
  readonly when: ScheduleWhen | null;
  readonly harness: HarnessKind | null;
  readonly model: string | null;
  readonly effort: string | null;
  /** Each session starts with Daybreak (ADR 0147). */
  readonly daybreak?: boolean | undefined;
  readonly permissionMode: PermissionMode;
  readonly placement: PlacementChoice;
}

/** Nothing can be saved until there is a message, a time and a Harness to run it. */
export const savable = (draft: ScheduleDraft) =>
  draft.message.trim() !== "" && draft.when !== null && draft.harness !== null;

const targetOf = (draft: ScheduleDraft, harness: HarnessKind): ScheduleTarget =>
  ScheduleTarget.cases.NewSession.make({
    start: withDaybreak(
      {
        harness,
        model: draft.model,
        effort: draft.effort,
        permissionMode: draft.permissionMode,
        placement: schedulePlacement(draft.placement),
      },
      draft.daybreak
    ),
  });

/** A new Schedule, or null while the draft isn't savable. */
export const createInput = (
  draft: ScheduleDraft,
  scheduleId: ScheduleId,
  workspaceId: WorkspaceId
): ScheduleCreateInput | null =>
  draft.when === null || draft.harness === null || !savable(draft)
    ? null
    : {
        scheduleId,
        workspaceId,
        message: draft.message.trim(),
        rule: draft.when.rule,
        zone: draft.when.zone,
        target: targetOf(draft, draft.harness),
      };

/** The edited Schedule's every field the page holds; null while the draft isn't savable. */
export const changeInput = (
  draft: ScheduleDraft,
  schedule: Schedule
): ScheduleChangeInput | null =>
  draft.when === null || draft.harness === null || !savable(draft)
    ? null
    : {
        scheduleId: schedule.id,
        message: draft.message.trim(),
        rule: draft.when.rule,
        zone: draft.when.zone,
        target: targetOf(draft, draft.harness),
      };
