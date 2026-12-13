/**
 * One Invite's Open and Decline (14-8, ADR 0145) as an XState machine used as a pure decider,
 * kept outside the card: one answer at a time, then the wait for the Host to list. The session
 * opens only if the user is still where they pressed Open.
 */
import { SessionId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";
import type { Result } from "../../../../shared/api.ts";
import type { InviteView } from "../../../../shared/sharingContract.ts";
import { inviteFrom } from "../model/copy.ts";

export interface InviteTarget {
  readonly hostKey: string;
  readonly sessionId: string;
}

export interface InviteContext {
  readonly target: InviteTarget | null;
  readonly failure: string | null;
}

export type InviteEvent =
  | { readonly type: "accept" }
  | { readonly type: "accepted"; readonly target: InviteTarget }
  | { readonly type: "acceptFailed"; readonly message: string }
  /** The Host lists as shared; `here` when the user is still where they pressed Open. */
  | { readonly type: "listed"; readonly here: boolean }
  | { readonly type: "timedOut" }
  /** The user moved before the Host listed: the session waits under Shared with you. */
  | { readonly type: "moved" }
  | { readonly type: "decline" }
  | { readonly type: "declined" }
  | { readonly type: "declineFailed"; readonly message: string };

const START: InviteContext = { target: null, failure: null };

type Args = { readonly context: InviteContext };

const accept = ({ context }: Args) => ({
  target: "accepting" as const,
  context: { ...context, failure: null },
});

const decline = ({ context }: Args) => ({
  target: "declining" as const,
  context: { ...context, failure: null },
});

export const inviteMachine = createMachine({
  id: "invite",
  schemas: {
    context: types<InviteContext>(),
    events: {
      accept: types<Record<string, never>>(),
      accepted: types<{ readonly target: InviteTarget }>(),
      acceptFailed: types<{ readonly message: string }>(),
      listed: types<{ readonly here: boolean }>(),
      timedOut: types<Record<string, never>>(),
      moved: types<Record<string, never>>(),
      decline: types<Record<string, never>>(),
      declined: types<Record<string, never>>(),
      declineFailed: types<{ readonly message: string }>(),
    },
    emitted: { open: types<{ readonly target: InviteTarget }>() },
  },
  context: START,
  initial: "idle",
  states: {
    idle: { on: { accept, decline } },
    accepting: {
      on: {
        accepted: ({ context, event }) => ({
          target: "waiting",
          context: { ...context, target: event.target },
        }),
        acceptFailed: ({ context, event }) => ({
          target: "failed",
          context: { ...context, failure: event.message },
        }),
      },
    },
    // Accepted: waiting for the connection store to list the owner's Host.
    waiting: {
      on: {
        listed: ({ context, event }, enq) => {
          if (event.here && context.target !== null)
            enq.emit({ type: "open", target: context.target });

          return { target: "opened" };
        },
        timedOut: { target: "unlisted" },
        moved: { target: "left" },
      },
    },
    opened: { type: "final" },
    /** Accepted, and the user moved on before the Host listed: nothing opens. */
    left: { type: "final" },
    /** Accepted, but the Host didn't list in time: the session waits under Shared with you. */
    unlisted: { type: "final" },
    declining: {
      on: {
        declined: { target: "declined" },
        declineFailed: ({ context, event }) => ({
          target: "failed",
          context: { ...context, failure: event.message },
        }),
      },
    },
    declined: { type: "final" },
    failed: { on: { accept, decline } },
  },
});

export type InviteSnapshot = ReturnType<typeof inviteMachine.resolveState>;

/** Open and Decline answer only from idle or after a failure. */
export const inviteIdle = (snapshot: InviteSnapshot) =>
  snapshot.value === "idle" || snapshot.value === "failed";

/** Why Open or Decline failed, under the card's lines; null otherwise. */
export const inviteFailure = (snapshot: InviteSnapshot): string | null =>
  snapshot.value === "failed" ? snapshot.context.failure : null;

/** Said once the wait runs out; the card is gone by then (the Invite left the feed). */
export const unlistedNote = (owner: string) =>
  `Accepted. ${owner}'s Host isn't connected yet; the session shows under Shared with you once it is.`;

export const invites = createMachineStore(inviteMachine);

/** Each accepted Invite's wait for its Host, by key, so a teardown can end it. */
const waits = new Map<string, () => void>();

/** Ends every wait, then forgets every Invite (a test's teardown). */
export const clearInvites = () => {
  for (const stop of waits.values()) stop();
  invites.clear();
};

export const inviteKey = (invite: InviteView) => `${invite.accountId}\u0000${invite.inviteId}`;

/** How long a just-accepted session may take to reach the Host list before it opens. */
export const OPEN_WAIT_MS = 15_000;

/** What the runner needs from the app: requests, the Host list, where the user is, and a clock. */
export interface InviteDeps {
  readonly accept: (invite: InviteView) => Promise<Result<InviteTarget>>;
  readonly decline: (invite: InviteView) => Promise<Result<unknown>>;
  /** Whether the connection store lists `hostKey` as shared. */
  readonly listed: (hostKey: string) => boolean;
  /** Calls back on any change to the Host list or the selection; returns the unsubscribe. */
  readonly watch: (onChange: () => void) => () => void;
  /** Where the user is: equal strings mean they haven't moved. */
  readonly place: () => string;
  readonly open: (target: { readonly hostKey: string; readonly sessionId: SessionId }) => void;
  readonly after: (ms: number, run: () => void) => () => void;
  /** Says something once the card may be gone (a toast). */
  readonly notify: (text: string) => void;
}

const waitForHost = (
  deps: InviteDeps,
  key: string,
  target: InviteTarget,
  from: { readonly place: string; readonly owner: string }
) => {
  let stop: () => void = () => undefined;

  const land = () => {
    // Moving away ends the wait: coming back later doesn't make it theirs to open.
    if (deps.place() !== from.place) {
      stop();
      invites.send(key, { type: "moved" });

      return;
    }

    if (!deps.listed(target.hostKey)) return;
    stop();
    const { emitted } = invites.step(key, { type: "listed", here: true });

    if (emitted.length > 0)
      deps.open({ hostKey: target.hostKey, sessionId: SessionId.make(target.sessionId) });
  };

  const unwatch = deps.watch(land);

  const cancel = deps.after(OPEN_WAIT_MS, () => {
    stop();

    if (invites.send(key, { type: "timedOut" })) deps.notify(unlistedNote(from.owner));
  });

  stop = () => {
    unwatch();
    cancel();
    waits.delete(key);
  };

  waits.set(key, stop);
  land();
};

/** Open: accepts once, then opens the session when its Host lists, if the user stayed put. */
export const acceptInvite = async (deps: InviteDeps, invite: InviteView) => {
  const key = inviteKey(invite);
  const from = deps.place();

  if (!invites.send(key, { type: "accept" })) return;
  const result = await deps.accept(invite);

  if (!result.ok) {
    invites.send(key, {
      type: "acceptFailed",
      message: result.error.message || "Couldn't open this invite.",
    });

    return;
  }

  invites.send(key, { type: "accepted", target: result.value });
  waitForHost(deps, key, result.value, { place: from, owner: inviteFrom(invite.owner) });
};

export const declineInvite = async (deps: InviteDeps, invite: InviteView) => {
  const key = inviteKey(invite);

  if (!invites.send(key, { type: "decline" })) return;
  const result = await deps.decline(invite);

  invites.send(
    key,
    result.ok
      ? { type: "declined" }
      : { type: "declineFailed", message: "Couldn't decline this invite. Try again." }
  );
};
