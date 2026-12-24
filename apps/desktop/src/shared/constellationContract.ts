/**
 * Constellation requests over IPC (C1-U2): each forwards the Daemon RPC of the same name on
 * the Host that owns the Constellation (the Lead's), with its payload unchanged.
 */
import {
  ConstellationAnswer,
  ConstellationDefaultsGet,
  ConstellationDispatch,
  ConstellationLogbookNote,
  ConstellationLoop,
  ConstellationMessage,
  ConstellationPlan,
  ConstellationReview,
  ConstellationSetState,
  ConstellationStatus,
  ConstellationWorkerStart,
  GetConstellationStats,
  HarnessSelection,
} from "@polaris/protocol";
import { Schema } from "effect";

const HostKey = Schema.String.check(Schema.isMinLength(1));

const onHost = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ hostKey: HostKey, ...fields });

export const ConstellationRequestInputs = {
  "constellation.plan": onHost(ConstellationPlan.payloadSchema.fields),
  "constellation.dispatch": onHost(ConstellationDispatch.payloadSchema.fields),
  "constellation.review": onHost(ConstellationReview.payloadSchema.fields),
  "constellation.answer": onHost(ConstellationAnswer.payloadSchema.fields),
  "constellation.message": onHost(ConstellationMessage.payloadSchema.fields),
  "constellation.set_state": onHost(ConstellationSetState.payloadSchema.fields),
  "constellation.status": onHost(ConstellationStatus.payloadSchema.fields),
  /** Sent to the worker's Host, not the Lead's: that is where its startup runs. */
  "constellation.worker.start": onHost(ConstellationWorkerStart.payloadSchema.fields),
  /** A note on a Task's Logbook (capability `constellation.logbook`). */
  "constellation.logbook.note": onHost(ConstellationLogbookNote.payloadSchema.fields),
  /** End a Loop or raise its Round cap (capability `constellation.loops`). */
  "constellation.loop": onHost(ConstellationLoop.payloadSchema.fields),
} as const;

export type ConstellationMethod = keyof typeof ConstellationRequestInputs;

/** One of a Host's `constellation.*` Host Settings, by its last part; null leaves it unset. */
export const ConstellationDefaultChange = Schema.Union([
  Schema.Struct({
    key: Schema.Literals(["defaults", "backend", "ui", "inspector", "navigatorLead"]),
    value: Schema.NullOr(HarnessSelection),
  }),
  Schema.Struct({ key: Schema.Literal("navigator"), value: Schema.Boolean }),
]);

/** A Host's own Constellation defaults: read whole, changed one setting at a time (ENG-1724). */
export const ConstellationDefaultsInputs = {
  "constellation.defaults.get": onHost(ConstellationDefaultsGet.payloadSchema.fields),
  "constellation.defaults.change": onHost({ change: ConstellationDefaultChange }),
} as const;

/** A Constellation's derived metrics (C1-M), from the Lead's Host; main prices its Usage. */
export const ConstellationStatsInputs = {
  "constellation.stats": onHost(GetConstellationStats.payloadSchema.fields),
} as const;
