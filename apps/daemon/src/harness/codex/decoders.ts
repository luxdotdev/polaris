import { Option, Schema } from "effect";
import * as P from "./protocol.ts";

/** Null when the payload isn't the shape Codex promised. */
export const decode = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const decodeOption = Schema.decodeUnknownOption(schema);

  return (input: P.RpcPayload): S["Type"] | null => Option.getOrNull(decodeOption(input));
};

export const decodeInitialize = decode(P.InitializeResponse);

export const decodeThread = decode(P.ThreadResponse);

export const decodeTurnStart = decode(P.TurnStartResponse);

export const decodeReviewStart = decode(P.ReviewStartResponse);

export const decodeTurnStarted = decode(P.TurnStartedNotification);

export const decodeTurnCompleted = decode(P.TurnCompletedNotification);

export const decodeItem = decode(P.ItemNotification);

export const decodeDelta = decode(P.DeltaNotification);

export const decodePlan = decode(P.TurnPlanUpdatedNotification);

export const decodeTokenUsage = decode(P.ThreadTokenUsageUpdatedNotification);

export const decodeResolved = decode(P.ServerRequestResolvedNotification);

export const decodeError = decode(P.ErrorNotification);

export const decodeName = decode(P.ThreadNameUpdatedNotification);
