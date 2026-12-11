/**
 * The model picker's staged picks (catalog 06-12, ADR 0145): a machine per card, kept outside the
 * component. Picks are staged field by field while the card is open and sent once when it closes,
 * or when the header switches Harness; Escape drops them.
 */
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";

export type ServiceTier = "default" | "priority" | null;

/** What the open card picked; a field it didn't touch is left out and keeps the session's value. */
export interface Staged {
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly serviceTier?: ServiceTier;
}

export interface StagingContext {
  /** The Harness the picks are for: a switch from the header sends them for this one. */
  readonly harness: string;
  readonly staged: Staged;
}

export type StagingEvent =
  | { readonly type: "open"; readonly harness: string }
  | { readonly type: "stage"; readonly patch: Staged }
  | { readonly type: "close" }
  | { readonly type: "escape" }
  | { readonly type: "switch"; readonly harness: string };

/** The picks to send, for the Harness they were staged for. */
export interface StagingSend {
  readonly type: "send";
  readonly harness: string;
  readonly staged: Staged;
}

const isEmpty = (staged: Staged) =>
  staged.model === undefined && staged.effort === undefined && staged.serviceTier === undefined;

const NOTHING: Staged = {};

export const stagingMachine = createMachine({
  id: "modelStaging",
  schemas: {
    context: types<StagingContext>(),
    events: {
      open: types<{ readonly harness: string }>(),
      stage: types<{ readonly patch: Staged }>(),
      close: types<Record<string, never>>(),
      escape: types<Record<string, never>>(),
      switch: types<{ readonly harness: string }>(),
    },
    emitted: { send: types<{ readonly harness: string; readonly staged: Staged }>() },
  },
  context: { harness: "", staged: NOTHING },
  initial: "closed",
  states: {
    closed: {
      on: {
        open: ({ event }) => ({
          target: "open" as const,
          context: { harness: event.harness, staged: NOTHING },
        }),
      },
    },
    open: {
      on: {
        stage: ({ context, event }) => ({
          context: { ...context, staged: { ...context.staged, ...event.patch } },
        }),
        close: ({ context }, enq) => {
          if (!isEmpty(context.staged))
            enq.emit({ type: "send", harness: context.harness, staged: context.staged });

          return { target: "closed" as const, context: { ...context, staged: NOTHING } };
        },
        escape: ({ context }) => ({
          target: "closed" as const,
          context: { ...context, staged: NOTHING },
        }),
        switch: ({ context, event }, enq) => {
          if (event.harness === context.harness) return undefined;

          if (!isEmpty(context.staged))
            enq.emit({ type: "send", harness: context.harness, staged: context.staged });

          return { context: { harness: event.harness, staged: NOTHING } };
        },
      },
    },
  },
});

export type StagingSnapshot = ReturnType<typeof stagingMachine.resolveState>;

/** One machine per open card, keyed by the card; a card forgets its key when it unmounts. */
export const stagings = createMachineStore(stagingMachine);

/** The machine emits only `send`; its store types what a step emitted loosely. */
export const isSend = (event: { readonly type: string }): event is StagingSend =>
  event.type === "send";

/** What the card shows: each staged field over the session's own. */
export const shownOf = (staged: Staged, current: Required<Staged>): Required<Staged> => ({
  model: staged.model === undefined ? current.model : staged.model,
  effort: staged.effort === undefined ? current.effort : staged.effort,
  serviceTier: staged.serviceTier === undefined ? current.serviceTier : staged.serviceTier,
});

/** The open card's picks; nothing once it is closed. */
export const stagedOf = (snapshot: StagingSnapshot): Staged =>
  snapshot.value === "open" ? snapshot.context.staged : NOTHING;
