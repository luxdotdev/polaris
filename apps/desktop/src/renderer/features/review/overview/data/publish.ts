/**
 * Each pull request's publish flow (09-10), kept outside the popover so a publish in flight
 * outlives it: a remounted Overview still shows it publishing, and its answer still lands.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import type { OpenPull } from "../../../../../shared/api.ts";
import { type PublishEvent, publishMachine, type PublishSnapshot } from "../model/publishFlow.ts";
import { publishDescription } from "./actions.ts";

type PullRef = Pick<OpenPull, "repo" | "number">;

/** What a publish sends: the walkthrough as it reads when Publish is pressed. */
export interface PublishInput {
  readonly pull: PullRef;
  readonly pullId: string;
  readonly body: string;
  readonly head: string;
}

const flows = createMachineStore(publishMachine);

const keyOf = (pull: PullRef) =>
  `${pull.repo.host ?? ""}/${pull.repo.owner}/${pull.repo.name}#${pull.number}`;

export const publishOf = (pull: PullRef): PublishSnapshot => flows.get(keyOf(pull));

export const usePublish = (pull: PullRef): PublishSnapshot => {
  const key = keyOf(pull);

  return useSyncExternalStore(flows.subscribe, () => flows.get(key));
};

const send = async (input: PublishInput) => {
  const done = await publishDescription(input.pull, input.pullId, input.body, input.head);

  flows.step(
    keyOf(input.pull),
    done.ok ? { type: "succeed" } : { type: "fail", message: done.message }
  );
};

/** Steps the flow; a `publish` it emits sends `input`. */
export const stepPublish = (input: PublishInput, event: PublishEvent) => {
  const { emitted } = flows.step(keyOf(input.pull), event);

  if (emitted.some((e) => e.type === "publish")) void send(input);
};

/** A test's teardown. */
export const clearPublishes = () => flows.clear();
