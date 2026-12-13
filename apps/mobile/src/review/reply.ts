/**
 * Send back's reply in Review's action bar (18-6): closed, typing, sending, or failed with the
 * reply kept to send again. Snapshots live outside the bar, keyed by the Turn's send-back slot, so
 * a failure or a send in flight outlives the screen.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { createMachine, type EventFromLogic, types } from "xstate";
import type { AcceptState } from "./model.ts";

export interface ReplyContext {
  /** What the user typed; kept through a send until the Host takes it. */
  readonly text: string;
  /** Why the last send failed; set only in `failed`. */
  readonly error: string | null;
}

export const replyEvents = {
  open: types<Record<string, never>>(),
  edit: types<{ readonly text: string }>(),
  cancel: types<Record<string, never>>(),
  send: types<Record<string, never>>(),
  sent: types<Record<string, never>>(),
  failed: types<{ readonly message: string }>(),
};

const CLOSED: ReplyContext = { text: "", error: null };

const sendable = ({ context }: { readonly context: ReplyContext }) =>
  context.text.trim() === ""
    ? undefined
    : { target: "sending", context: { ...context, error: null } };

const edit = ({ event }: { readonly event: { readonly text: string } }) => ({
  target: "typing",
  context: { text: event.text, error: null },
});

export const replyMachine = createMachine({
  id: "reply",
  schemas: { context: types<ReplyContext>(), events: replyEvents },
  context: CLOSED,
  initial: "closed",
  states: {
    closed: { on: { open: { target: "typing" } } },
    typing: { on: { edit, send: sendable, cancel: { target: "closed", context: CLOSED } } },
    // In flight: the reply can't change or go twice until the Host answers.
    sending: {
      on: {
        sent: { target: "closed", context: CLOSED },
        failed: ({ context, event }) => ({
          target: "failed",
          context: { ...context, error: event.message },
        }),
      },
    },
    failed: { on: { edit, send: sendable, cancel: { target: "closed", context: CLOSED } } },
  },
});

export type ReplySnapshot = ReturnType<typeof replyMachine.resolveState>;

export type ReplyEvent = EventFromLogic<typeof replyMachine>;

/** The user's part of the flow: the Host's answer comes through `openReplies`' send. */
export type ReplyAction = Extract<ReplyEvent, { type: "open" | "edit" | "cancel" | "send" }>;

export type ReplyState = "closed" | "typing" | "sending" | "failed";

/** Sends the reply's text; answers why it failed, or null. */
export type ReplySubmit = (text: string) => Promise<string | null>;

export const openReplies = () => {
  const store = createMachineStore(replyMachine);

  /** Steps the reply; a send that the machine takes goes to the Host once, and its answer lands. */
  const act = (key: string, action: ReplyAction, submit: ReplySubmit) => {
    const step = store.step(key, action);

    if (action.type !== "send" || !step.changed) return;
    const { text } = step.snapshot.context;

    void submit(text).then((failure) =>
      store.send(key, failure === null ? { type: "sent" } : { type: "failed", message: failure })
    );
  };

  return { get: store.get, subscribe: store.subscribe, act, clear: store.clear };
};

/** The running app's replies. */
export const replies = openReplies();

export type ReplyView = Data.TaggedEnum<{
  /** `canOpen` false once Accept is going or done: there's nothing left to send back. */
  Closed: { readonly canOpen: boolean };
  Typing: { readonly text: string; readonly canSend: boolean };
  Sending: { readonly text: string };
  Failed: { readonly text: string; readonly message: string };
}>;

export const ReplyView = Data.taggedEnum<ReplyView>();

export interface ReplyInput {
  readonly state: ReplyState;
  readonly context: ReplyContext;
  readonly accept: AcceptState["kind"];
}

/** The bar's reply from its machine and Accept: a confirmed or accepted Turn closes it. */
export const replyOf = ({ state, context, accept }: ReplyInput): ReplyView => {
  if (state === "sending") return ReplyView.Sending({ text: context.text });

  if (accept === "sending" || accept === "accepted") return ReplyView.Closed({ canOpen: false });

  if (state === "typing")
    return ReplyView.Typing({ text: context.text, canSend: context.text.trim() !== "" });

  if (state === "failed")
    return ReplyView.Failed({ text: context.text, message: context.error ?? "" });

  return ReplyView.Closed({ canOpen: true });
};

/** `replyOf` over a stored snapshot. */
export const replyViewOf = (snapshot: ReplySnapshot, accept: AcceptState["kind"]): ReplyView =>
  // SAFETY: the machine's states are exactly ReplyState's four, all flat.
  replyOf({ state: snapshot.value, context: snapshot.context, accept });
