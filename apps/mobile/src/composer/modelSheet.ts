/**
 * The model sheet's decisions, as the Desktop App's session composer makes them
 * (`harness/model/models.ts`): how a Model pick takes effect, the effort it runs with, and the
 * permission modes the Host offers.
 */
import {
  type Capability,
  Command,
  type HarnessKind,
  type Model,
  MODEL_ACCESS_DENIED,
  type ModelId,
  type PermissionMode,
  type ReasoningEffort,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Data } from "effect";
import { PERMISSION_MODES, type PermissionOption } from "../newSession/model.ts";

export type ModelChange = Data.TaggedEnum<{
  /** `SetModel` between Turns. */
  Set: Record<never, never>;
  /** The Harness can't switch: a pick forks a new session. */
  Fork: Record<never, never>;
  /** The Host said how, and it can't happen now. */
  Blocked: { readonly reason: string };
  /** The Host hasn't said yet whether the Harness switches: asking, or the ask failed. */
  Unchecked: { readonly reason: string };
}>;

export const ModelChange = Data.taggedEnum<ModelChange>();

export interface ChangeContext {
  /** The Harness can switch Model mid-session (`HarnessModels.switchesModel`). */
  readonly switchesModel: boolean;
  readonly capabilities: ReadonlyArray<Capability>;
  readonly turnInFlight: boolean;
  readonly hasFinishedTurn: boolean;
}

/** `SetModel` between Turns; a Fork where the Harness can't switch; else why not. */
export const modelChange = (ctx: ChangeContext): ModelChange => {
  if (ctx.switchesModel && ctx.capabilities.includes("session.set-model"))
    return ctx.turnInFlight
      ? ModelChange.Blocked({ reason: "Switch model once this turn ends" })
      : ModelChange.Set();

  if (ctx.capabilities.includes("session.fork") && ctx.hasFinishedTurn) return ModelChange.Fork();

  return ModelChange.Blocked({ reason: "This harness can't switch model in a session yet" });
};

export const SET_NOTE = "Applies from the next turn";

/** What a pick will do, for the note under the Models; null when no pick goes through. */
export const changeNote = (change: ModelChange): string | null =>
  ModelChange.$match(change, {
    Set: () => SET_NOTE,
    Fork: () => "This harness can't switch model in a session; picking one forks a new session",
    Blocked: () => null,
    Unchecked: () => null,
  });

/** Whether a Model or effort pick goes through: only a set or a fork does. */
export const picks = (change: ModelChange): boolean =>
  ModelChange.$match(change, {
    Set: () => true,
    Fork: () => true,
    Blocked: () => false,
    Unchecked: () => false,
  });

export type ModelSection = Data.TaggedEnum<{
  /** The Models to pick from, and the one line under them. */
  Models: {
    readonly models: ReadonlyArray<Model>;
    readonly locked: boolean;
    readonly line: string | null;
  };
  /** The Host answered with no Models: the chip's words and that the Harness doesn't list them. */
  Unlisted: { readonly line: string };
  /** No Models yet and the Host hasn't answered: only that, never that it lists none. */
  Unchecked: { readonly line: string };
}>;

export const ModelSection = Data.taggedEnum<ModelSection>();

/** The sheet's Model section says one thing: its Models, that there are none, or that it's checking. */
export const modelSectionOf = (input: {
  readonly models: ReadonlyArray<Model>;
  readonly change: ModelChange;
  readonly note: string | null;
  readonly label: string;
}): ModelSection => {
  const { models, change } = input;

  const unlisted = () =>
    ModelSection.Unlisted({ line: `${input.label} · this harness doesn't list its models` });

  if (models.length > 0)
    return ModelSection.Models({
      models,
      locked: !picks(change),
      line: ModelChange.$match(change, {
        Set: () => input.note,
        Fork: () => input.note,
        Blocked: ({ reason }) => reason,
        Unchecked: ({ reason }) => reason,
      }),
    });

  return ModelChange.$match(change, {
    Set: unlisted,
    Fork: unlisted,
    Blocked: unlisted,
    Unchecked: ({ reason }) => ModelSection.Unchecked({ line: reason }),
  });
};

/** What Polaris sends when a Harness doesn't say a Model's default effort. */
const FALLBACK_EFFORT = "medium";

/** The effort a Model runs with when none is picked: its default, else medium, else its first. */
export const defaultEffort = (model: Model): ReasoningEffort | null => {
  if (model.defaultEffort !== null) return model.defaultEffort;

  if (model.efforts.includes(FALLBACK_EFFORT)) return FALLBACK_EFFORT;

  return model.efforts[0] ?? null;
};

/** The chosen effort if the Model takes it, else its default. */
export const effortFor = (model: Model, chosen: ReasoningEffort | null): ReasoningEffort | null =>
  chosen !== null && model.efforts.includes(chosen) ? chosen : defaultEffort(model);

/** "claude-opus-5-5[1m]": a listed Model's id with a variant the Harness adds in brackets. */
const VARIANT = /^(.+)\[([^\]]+)\]$/;

const variantOf = (id: string): { readonly base: string; readonly variant: string | null } => {
  const [, base, variant] = VARIANT.exec(id) ?? [];

  return base === undefined || variant === undefined
    ? { base: id, variant: null }
    : { base, variant };
};

/**
 * The session's Model in the list, or the listed Model its variant is of; the Harness's default
 * only while the session names none. An unlisted id is no Model, never the default's.
 */
export const currentModel = (models: ReadonlyArray<Model>, id: ModelId | null): Model | null => {
  if (id === null) return models.find((m) => m.isDefault) ?? null;

  return models.find((m) => m.id === id) ?? models.find((m) => m.id === variantOf(id).base) ?? null;
};

/** The chip's words: "Opus 5.5", "Opus 5.5 · 1M" for a variant, the raw id when unlisted. */
export const modelLabel = (model: Model | null, id: string | null): string => {
  if (model === null) return id ?? "Default";
  const variant = id === null || id === model.id ? null : variantOf(id).variant;

  return variant === null ? model.name : `${model.name} · ${variant.toUpperCase()}`;
};

/**
 * The modes the Host offers for a Harness: Plan needs `session.plan-mode`, and only those the
 * Harness keeps (`HarnessAvailability.permissionModes`, ENG-1052); all while that's unknown.
 */
export const permissionModesFor = (
  capabilities: ReadonlyArray<Capability>,
  kept?: ReadonlyArray<PermissionMode>
): ReadonlyArray<PermissionOption> =>
  PERMISSION_MODES.filter(
    (p) =>
      (p.mode !== "plan" || capabilities.includes("session.plan-mode")) &&
      (kept === undefined || kept.includes(p.mode))
  );

export const setPermissionCommand = (sessionId: SessionId, permissionMode: PermissionMode) =>
  Command.cases.SetPermissionMode.make({ sessionId, permissionMode });

export type DaybreakChoice = Data.TaggedEnum<{
  /** Not Codex, no `session.daybreak`, or a Model that doesn't take Daybreak or says nothing. */
  Hidden: Record<never, never>;
  Offered: { readonly on: boolean };
  /** The account isn't enrolled: shown off, with the Daemon's words. */
  Refused: { readonly reason: string };
}>;

export const DaybreakChoice = Data.taggedEnum<DaybreakChoice>();

/** Daybreak for the session (ADR 0147), as the Desktop App's picker offers it. */
export const daybreakChoiceOf = (input: {
  readonly harness: HarnessKind;
  readonly capabilities: ReadonlyArray<Capability>;
  readonly model: Model | null;
  readonly on: boolean;
}): DaybreakChoice => {
  const { model } = input;

  if (
    input.harness !== "codex" ||
    !input.capabilities.includes("session.daybreak") ||
    model?.daybreak == null
  )
    return DaybreakChoice.Hidden();

  if (model.daybreak === "available") return DaybreakChoice.Offered({ on: input.on });

  return model.daybreak === "enrollmentRequired"
    ? DaybreakChoice.Refused({ reason: MODEL_ACCESS_DENIED.daybreak })
    : DaybreakChoice.Hidden();
};

/**
 * Daybreak a pick sends: on only for a Model that takes it, so a switch away turns it off; left
 * out for a Host without `session.daybreak`.
 */
export const daybreakFor = (
  capabilities: ReadonlyArray<Capability>,
  model: Model,
  wanted: boolean
): boolean | undefined =>
  capabilities.includes("session.daybreak") ? wanted && model.daybreak === "available" : undefined;

export const setModelCommand = (
  sessionId: SessionId,
  model: Model,
  chosen: ReasoningEffort | null,
  daybreak?: boolean
): Command => {
  const set = { sessionId, model: model.id, effort: effortFor(model, chosen) };

  return Command.cases.SetModel.make(daybreak === undefined ? set : { ...set, daybreak });
};

/** A Fork from the last finished Turn, on another Harness or another Model of this one. */
export const forkCommand = (fork: {
  readonly sessionId: SessionId;
  readonly fromSessionId: SessionId;
  readonly fromTurnId: TurnId;
  readonly harness: HarnessKind;
  readonly model: Model | null;
  readonly effort: ReasoningEffort | null;
  /** Left out keeps the parent's for the same Harness and Model. */
  readonly daybreak?: boolean | undefined;
}): Command => {
  const command = {
    sessionId: fork.sessionId,
    fromSessionId: fork.fromSessionId,
    fromTurnId: fork.fromTurnId,
    harness: fork.harness,
    model: fork.model?.id ?? null,
    effort: fork.model === null ? null : effortFor(fork.model, fork.effort),
  };

  return Command.cases.ForkSession.make(
    fork.daybreak === undefined ? command : { ...command, daybreak: fork.daybreak }
  );
};

/** Whether a tap on `model` picks it: any other Model, or the shown one when it's only a default. */
export const tapPicks = (
  input: { readonly model: Model | null; readonly reselect?: boolean },
  model: Model
): boolean => model.id !== input.model?.id || input.reselect === true;
