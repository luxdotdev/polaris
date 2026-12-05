/**
 * ↑ on a steer (ENG-1136): the `steer` scene's outbox, with the Host answering `RecallSteer`
 * as taken in (`steer-recall`) or withdrawn (`steer-withdraw`).
 */
import type { DispatchAck } from "@polaris/protocol";
import { Predicate } from "effect";
import type { RequestInput } from "../../../../shared/api.ts";

export const STEER_RECALL_SCENES = ["steer-recall", "steer-withdraw"] as const;

type SteerRecallScene = (typeof STEER_RECALL_SCENES)[number];

export const isSteerRecallScene = (scene: string): scene is SteerRecallScene =>
  STEER_RECALL_SCENES.some((name) => name === scene);

/** `dispatch`'s ack: a `RecallSteer` gets the scene's answer. */
export const previewDispatch = (scene: string, input: RequestInput<"dispatch">): DispatchAck =>
  Predicate.isTagged(input.command, "RecallSteer")
    ? { sequence: null, recall: scene === "steer-withdraw" ? "withdrawn" : "taken-in" }
    : { sequence: null };
