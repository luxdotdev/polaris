/**
 * Each pull request's Submit review popover (01-7), kept outside it so a submit or discard in
 * flight outlives the popover: reopened, it still shows the request, and its answer still lands.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import type { ReviewEvent } from "../../../../shared/github.ts";
import { type SubmitEvent, submitMachine, type SubmitSnapshot } from "../model/submitFlow.ts";
import { type Done, discardReview, submitReview } from "./actions.ts";
import { setSummary } from "./store.ts";

const flows = createMachineStore(submitMachine);

export const submitFlowOf = (subjectKey: string): SubmitSnapshot => flows.get(subjectKey);

export const useSubmitFlow = (subjectKey: string): SubmitSnapshot =>
  useSyncExternalStore(flows.subscribe, () => flows.get(subjectKey));

/** Open, close and choose: steps the machine alone. */
export const stepSubmit = (subjectKey: string, event: SubmitEvent) => flows.send(subjectKey, event);

const settle = (subjectKey: string, done: Done) =>
  flows.send(subjectKey, done.ok ? { type: "succeed" } : { type: "fail", message: done.message });

/** A request that threw answers as a refusal, so the form never stays sending. */
const answerOf = (request: () => Promise<Done>): Promise<Done> =>
  request().catch((cause: unknown) => ({
    ok: false,
    message: cause instanceof Error ? cause.message : String(cause),
  }));

/** Submits the chosen event, only from the form; once GitHub took it the summary clears. */
export const sendSubmit = async (subjectKey: string, body: string) => {
  const event: ReviewEvent = flows.get(subjectKey).context.event;

  if (!flows.send(subjectKey, { type: "submit" })) return;
  const done = await answerOf(() => submitReview(subjectKey, event, body));

  if (done.ok) setSummary(subjectKey, "");
  settle(subjectKey, done);
};

/** Throws the pending review away, only from the form; a refusal shows in it. */
export const sendDiscard = async (subjectKey: string) => {
  if (!flows.send(subjectKey, { type: "discard" })) return;
  settle(subjectKey, await answerOf(() => discardReview(subjectKey)));
};

/** A test's teardown. */
export const clearSubmitFlows = () => flows.clear();
