/**
 * A review bot's command (08-13) as a pure decider: chosen from the menu, confirmed (or posted
 * at once to a confirmed bot), posting, and failed back into its confirm. One post at a time
 * per bot, and a confirm dismissed mid-post never reopens on its own.
 */
import { createMachine, type EventFromLogic, types } from "xstate";
import type { BotCommand } from "./botSummary.ts";

/** The confirm while a command posts: open, never shown (a confirmed bot), or dismissed. */
export type PostConfirm = "open" | "none" | "dismissed";

export interface BotCommandContext {
  /** The command chosen, confirming or posting; null when idle. */
  readonly command: BotCommand | null;
  /** Teach's words. */
  readonly text: string;
  /** The last post's refusal, shown in the confirm of the command that failed. */
  readonly error: string | null;
  readonly confirm: PostConfirm;
}

const IDLE: BotCommandContext = { command: null, text: "", error: null, confirm: "none" };

const toIdle = () => ({ target: "idle" as const, context: IDLE });

const choose = (
  { event }: { readonly event: { readonly command: BotCommand; readonly confirmed: boolean } },
  enq: { readonly emit: (e: { readonly type: "post" }) => void }
) => {
  const { command } = event;

  // Teach always asks for its words; any other command to a confirmed bot posts at once.
  if (event.confirmed && command.command !== "memory") {
    enq.emit({ type: "post" });

    return {
      target: "posting" as const,
      context: { command, text: "", error: null, confirm: "none" as const },
    };
  }

  return { target: "queued" as const, context: { ...IDLE, command } };
};

export const botCommandMachine = createMachine({
  id: "botCommand",
  schemas: {
    context: types<BotCommandContext>(),
    events: {
      choose: types<{ readonly command: BotCommand; readonly confirmed: boolean }>(),
      /** The menu finished closing: a queued confirm opens now (its focus would dismiss it before). */
      menuClosed: types<Record<string, never>>(),
      type: types<{ readonly text: string }>(),
      post: types<Record<string, never>>(),
      cancel: types<Record<string, never>>(),
      succeed: types<Record<string, never>>(),
      fail: types<{ readonly message: string }>(),
    },
    emitted: {
      /** Post the context's command and text now. */
      post: types<Record<string, never>>(),
      /** The post failed with its confirm dismissed: say so elsewhere. */
      failed: types<{ readonly message: string }>(),
      /** The post landed: the bot is confirmed from now on. */
      posted: types<Record<string, never>>(),
    },
  },
  context: IDLE,
  initial: "idle",
  states: {
    idle: { on: { choose } },
    queued: {
      on: {
        choose,
        menuClosed: ({ context }) => ({ target: "confirming" as const, context }),
        cancel: toIdle,
      },
    },
    confirming: {
      on: {
        choose,
        type: ({ context, event }) => ({
          target: "confirming" as const,
          context: { ...context, text: event.text },
        }),
        post: ({ context }, enq) => {
          if (context.command?.command === "memory" && context.text.trim() === "") return undefined;
          enq.emit({ type: "post" });

          return {
            target: "posting" as const,
            context: { ...context, error: null, confirm: "open" as const },
          };
        },
        cancel: toIdle,
      },
    },
    posting: {
      on: {
        cancel: ({ context }) =>
          context.confirm === "open"
            ? { target: "posting" as const, context: { ...context, confirm: "dismissed" as const } }
            : undefined,
        succeed: (_, enq) => {
          enq.emit({ type: "posted" });

          return toIdle();
        },
        fail: ({ context, event }, enq) => {
          if (context.confirm === "dismissed") {
            enq.emit({ type: "failed", message: event.message });

            return toIdle();
          }

          return {
            target: "confirming" as const,
            context: { ...context, error: event.message, confirm: "none" as const },
          };
        },
      },
    },
  },
});

export type BotCommandSnapshot = ReturnType<typeof botCommandMachine.resolveState>;

export type BotCommandEvent = EventFromLogic<typeof botCommandMachine>;

/** What the menu and its confirm show, from the snapshot alone. */
export const botMenuViewOf = (snapshot: BotCommandSnapshot) => {
  const { command, text, error, confirm } = snapshot.context;
  const posting = snapshot.value === "posting";
  const confirmOpen = snapshot.value === "confirming" || (posting && confirm === "open");

  return {
    /** The command posting now, which the menu names while its items are off. */
    posting: posting ? command : null,
    confirm: confirmOpen ? command : null,
    text,
    error: snapshot.value === "confirming" ? error : null,
  };
};
