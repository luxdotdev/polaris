/**
 * How a Model pick takes effect in the sheet, from what the Host has said of the Harness so far,
 * and the sheet's changes (SetModel, SetPermissionMode, ForkSession) sent at most one at a time.
 */
import type { Capability, Command, HarnessKind, Model } from "@polaris/protocol";
import { createActionStore } from "@polaris/view-state";
import { Option } from "effect";
import { ModelChange, modelChange } from "./modelSheet.ts";

/** Where the thread's `harness.models` ask is: only a reply says whether the Harness switches. */
export type ModelsListing = "asking" | "failed" | "listed";

export interface SheetChangeInput {
  readonly listing: ModelsListing;
  /** `HarnessModels.switchesModel` from the reply; false until it lands. */
  readonly switchesModel: boolean;
  readonly capabilities: ReadonlyArray<Capability>;
  readonly turnInFlight: boolean;
  readonly hasFinishedTurn: boolean;
}

const UNKNOWN: Record<Exclude<ModelsListing, "listed">, string> = {
  asking: "Checking this harness's models…",
  failed: "Couldn't check this harness's models. Reopen to try again.",
};

/** A pick waits for the Host's reply: Models from the cache never say whether the Harness switches. */
export const sheetChangeOf = (input: SheetChangeInput): ModelChange =>
  input.listing === "listed"
    ? modelChange(input)
    : ModelChange.Unchecked({ reason: UNKNOWN[input.listing] });

/** One `harness.models` ask: a new Host, Harness, connection or reopen after a failure is another. */
export interface ModelsAsk {
  readonly hostId: string;
  readonly harness: HarnessKind;
  /** The connection's epoch: a reconnect asks again. */
  readonly epoch: number;
  /** Reopens after a failure, each asking again. */
  readonly asks: number;
}

export interface ModelsAnswer {
  readonly ask: ModelsAsk;
  readonly listing: Exclude<ModelsListing, "asking">;
  readonly models: ReadonlyArray<Model>;
  readonly switchesModel: boolean;
}

export interface ModelsShown {
  readonly listing: ModelsListing;
  readonly models: ReadonlyArray<Model>;
  readonly switchesModel: boolean;
}

const ASKING: ModelsShown = { listing: "asking", models: [], switchesModel: false };

const sameAsk = (a: ModelsAsk, b: ModelsAsk) =>
  a.hostId === b.hostId && a.harness === b.harness && a.epoch === b.epoch && a.asks === b.asks;

/** An answer holds only for the ask it answers; any other ask reads as asking until it lands. */
export const listingOf = (answer: ModelsAnswer | null, ask: ModelsAsk): ModelsShown =>
  answer !== null && sameAsk(answer.ask, ask) ? answer : ASKING;

export const CHANGE_FAILED = "Couldn't change it. Try again.";

/** One change per session at a time, kept outside the sheet so a reopened sheet still sees it. */
export const sheetChanges = createActionStore<true, string>({ defect: () => CHANGE_FAILED });

export const changeKey = (hostId: string, sessionId: string) => `${hostId}/${sessionId}`;

/**
 * Sends one change and says whether the Host took it. False without sending while another change
 * on the session is in flight, so a second tap never forks twice.
 */
export const runChange = async (
  key: string,
  dispatch: (command: Command) => Promise<void>,
  command: Command
): Promise<boolean> => {
  const outcome = await sheetChanges.run(key, () =>
    dispatch(command).then(
      () => ({ ok: true, value: true }) as const,
      () => ({ ok: false, error: CHANGE_FAILED }) as const
    )
  );

  return Option.isSome(outcome) && outcome.value.ok;
};
