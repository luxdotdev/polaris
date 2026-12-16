/**
 * A comment being written at an anchor, as a pure decider (01-6, 01-9): closed, writing,
 * sending. While it sends it can't be edited, moved or closed, so what lands is what was sent
 * and a refusal always comes back to it. A new place moves it with its text.
 */
import { createMachine, type EventFromLogic, types } from "xstate";

export interface DraftContext<A, F> {
  /** Where it is; null only while closed. */
  readonly anchor: A | null;
  readonly text: string;
  /** What else it carries (the composer's linked finding and the draft it moves). */
  readonly extra: F;
  /** The last send's refusal, cleared by an edit or the next send. */
  readonly error: string | null;
}

export interface DraftSeed<F> {
  readonly text?: string | undefined;
  readonly extra?: Partial<F> | undefined;
}

const seeded = <F>(seed: DraftSeed<F> | undefined) =>
  seed !== undefined && (seed.text !== undefined || seed.extra !== undefined);

/** The draft machine for an anchor `A` and extras `F`; build it once per kind of draft. */
export const draftMachine = <A, F>(blank: F) => {
  const closed = (): DraftContext<A, F> => ({ anchor: null, text: "", extra: blank, error: null });

  type Context = DraftContext<A, F>;

  // A seed replaces the draft (an explicit "Comment on this"); a bare open moves it, text and all.
  const open = ({
    context,
    event,
  }: {
    readonly context: Context;
    readonly event: { readonly anchor: A; readonly seed?: DraftSeed<F> | undefined };
  }) => {
    const { anchor, seed } = event;

    const next: Context = seeded(seed)
      ? {
          anchor,
          text: seed?.text ?? "",
          extra: { ...blank, ...seed?.extra },
          error: null,
        }
      : { ...context, anchor };

    return { target: "writing" as const, context: next };
  };

  return createMachine({
    id: "commentDraft",
    schemas: {
      context: types<Context>(),
      events: {
        open: types<{ readonly anchor: A; readonly seed?: DraftSeed<F> | undefined }>(),
        edit: types<{
          readonly text?: string | undefined;
          readonly extra?: Partial<F> | undefined;
        }>(),
        close: types<Record<string, never>>(),
        send: types<Record<string, never>>(),
        succeed: types<Record<string, never>>(),
        fail: types<{ readonly message: string }>(),
      },
    },
    context: closed(),
    initial: "closed",
    states: {
      closed: {
        on: {
          open: ({ event }) => open({ context: closed(), event }),
        },
      },
      writing: {
        on: {
          open,
          edit: ({ context, event }) => ({
            target: "writing" as const,
            context: {
              ...context,
              text: event.text ?? context.text,
              extra: { ...context.extra, ...event.extra },
              error: null,
            },
          }),
          close: () => ({ target: "closed" as const, context: closed() }),
          send: ({ context }) =>
            context.text.trim() === ""
              ? undefined
              : { target: "sending" as const, context: { ...context, error: null } },
        },
      },
      sending: {
        on: {
          succeed: () => ({ target: "closed" as const, context: closed() }),
          fail: ({ context, event }) => ({
            target: "writing" as const,
            context: { ...context, error: event.message },
          }),
        },
      },
    },
  });
};

export type DraftMachine<A, F> = ReturnType<typeof draftMachine<A, F>>;

export type DraftSnapshot<A, F> = ReturnType<DraftMachine<A, F>["resolveState"]>;

export type DraftEvent<A, F> = EventFromLogic<DraftMachine<A, F>>;
