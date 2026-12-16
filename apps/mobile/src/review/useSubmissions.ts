/** Review's submission slots in React, sending through the Host's live connection. */
import type { Command } from "@polaris/protocol";
import { Effect } from "effect";
import { useCallback, useSyncExternalStore } from "react";
import type { LiveHost } from "../runtime/hostConnection.ts";
import { dispatchReview } from "./actions.ts";
import { type SubmissionState, submissionsFor } from "./submissions.ts";

export interface ReviewSubmit {
  /** Answers why it failed, or null; an away Host names its Connection State. */
  readonly submit: (
    slot: string,
    payload: string,
    build: (itemId: string) => Command
  ) => Promise<string | null>;
  readonly state: (slot: string) => SubmissionState | null;
  /** Changes whenever a slot's state does, for memos that read `state`. */
  readonly version: number;
}

/** The Host's slots, shared by every view that submits for it and kept across their remounts. */
export const useReviewSubmissions = (
  hostId: string,
  live: LiveHost | null,
  away: string | null = null
): ReviewSubmit => {
  const submissions = submissionsFor(hostId);
  const version = useSyncExternalStore(submissions.subscribe, submissions.version);

  const submit = useCallback<ReviewSubmit["submit"]>(
    (slot, payload, build) =>
      // Without a connection the slot still records why, so the failure shows where its slot is read.
      submissions.submit(slot, payload, build, (command, id) =>
        live === null
          ? Effect.fail({ message: away ?? "The host isn't connected" })
          : dispatchReview(live.client, command, id)
      ),
    [live, submissions, away]
  );

  return { submit, state: submissions.state, version };
};
