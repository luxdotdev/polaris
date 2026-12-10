import type { DomainEvent, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { Deciding, Decision } from "../../engine/decider.ts";
import { decideSession } from "../../engine/session.ts";
import type { SessionInput } from "../../engine/session.inputs.ts";
import {
  capPermission,
  subagentModeRefusal,
  subagentParent,
} from "../../engine/sessionGrantPolicy.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";

type ModeInput = Extract<SessionInput, { type: "permissionMode.set" }>;

// Some Harnesses only apply a new mode on their next Turn.
const stopForCap = (record: SessionRecord, at: string) =>
  decideSession(record, { type: "turn.interrupt", force: false, at }).events;

const capChildren = (model: ReadModel, parent: SessionId, { permissionMode, at }: ModeInput) => {
  const events: Array<DomainEvent> = [];

  for (const record of model.sessions.values()) {
    const { session } = record;

    if (session.subagent?.parentSessionId !== parent || session.state === "archived") continue;
    const mode = capPermission(session.permissionMode, permissionMode);

    if (mode === session.permissionMode) continue;
    events.push(
      ...decideSession(record, {
        type: "permissionMode.set",
        permissionMode: mode,
        modeRefusal: null,
        argvMode: null,
        at,
      }).events,
      ...stopForCap(record, at)
    );
  }

  return events;
};

export const setPermissionMode = (d: Deciding, id: SessionId, input: ModeInput): Decision =>
  d.withSession(id, (record) => {
    const { session } = record;
    const refusal = subagentModeRefusal(d.model, record, input.permissionMode);

    if (refusal !== null) return d.reject(refusal);

    const tightening =
      capPermission(session.permissionMode, input.permissionMode) !== session.permissionMode;

    if (!tightening) return d.lifecycle(record, input);

    if (session.subagent !== undefined)
      return d
        .lifecycle(record, { ...input, argvMode: null })
        .pipe(Effect.map((events) => [...events, ...stopForCap(record, input.at)]));

    return d
      .lifecycle(record, input)
      .pipe(Effect.map((events) => [...capChildren(d.model, id, input), ...events]));
  });

export const unarchiveAtCappedMode = (d: Deciding, id: SessionId): Decision =>
  d.withSession(id, (record) => {
    if (record.session.subagent === undefined)
      return d.lifecycle(record, { type: "session.unarchive", permissionCeiling: null });
    const parent = subagentParent(d.model, record);

    return parent === undefined
      ? d.reject("The Polaris Subagent's parent is missing.")
      : d.lifecycle(record, {
          type: "session.unarchive",
          permissionCeiling: parent.permissionMode,
        });
  });
