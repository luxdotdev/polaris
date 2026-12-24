/** What a Schedule's Grant Approval says: all of what it does, so it may be answered from its text. */
import {
  type Schedule,
  SchedulePlacement,
  type ScheduleRule,
  type ScheduleTarget,
  type SessionId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { oneLine } from "../engine/grantAction.ts";
import type { ReadModel } from "../store/model.ts";
import { defaultGrace } from "./time.ts";

type Described = Pick<Schedule, "workspaceId" | "message" | "rule" | "zone" | "target"> & {
  readonly endsAt?: Schedule["endsAt"] | undefined;
  readonly graceSeconds?: Schedule["graceSeconds"] | undefined;
};

const ruleText = (rule: ScheduleRule, zone: string) =>
  Predicate.isTagged(rule, "Once") ? `Once at ${rule.at}` : `${rule.expression} (${zone})`;

/** How late it may still run, where that isn't the rule's default. */
const graceText = ({ rule, graceSeconds }: Described) => {
  if (graceSeconds === undefined || graceSeconds === defaultGrace(rule)) return [];

  return [
    graceSeconds === null
      ? "Runs however late it is"
      : `Runs only if at most ${graceSeconds} seconds late`,
  ];
};

const placed = SchedulePlacement.match({
  InPlace: () => [],
  NewWorktree: ({ baseRef }) => [`In a new worktree${baseRef === null ? "" : ` from ${baseRef}`}`],
  ExistingWorktree: ({ path }) => [`In ${path}`],
});

const targetText = (model: ReadModel, target: ScheduleTarget, caller?: SessionId) => {
  if (Predicate.isTagged(target, "OwnSession"))
    return caller === undefined || target.sessionId === caller
      ? ["Sends a Turn to this session"]
      : [
          `Sends a Turn to ${model.sessions.get(target.sessionId)?.session.title || target.sessionId}`,
        ];
  const { start } = target;

  return [
    `Starts ${start.harness} · ${start.permissionMode}`,
    ...placed(start.placement),
    `Model: ${start.model ?? "Harness default"}${start.daybreak === true ? " · Daybreak" : ""}`,
    ...(start.effort === null ? [] : [`Effort: ${start.effort}`]),
  ];
};

/**
 * What the Grant Approval shows: when, in which Workspace, what it starts, and the whole
 * message, never cut: it fires later with no one watching.
 */
export const scheduleDescription = (model: ReadModel, fields: Described, caller?: SessionId) => {
  const workspace = model.workspaces.get(fields.workspaceId)?.name ?? fields.workspaceId;

  return [
    `${ruleText(fields.rule, fields.zone)} in ${workspace}`,
    ...(fields.endsAt == null ? [] : [`Until ${fields.endsAt}`]),
    ...graceText(fields),
    ...targetText(model, fields.target, caller),
  ]
    .map(oneLine)
    .concat(fields.message)
    .join("\n");
};
