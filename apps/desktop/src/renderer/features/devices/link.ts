/**
 * Link a device's panel as a pure decider (V-339): a link the Host opened is closed only once its
 * cancel is confirmed, a refused cancel keeps it with Retry, and a late offer is cancelled.
 */
import { Match } from "effect";
import type { IpcError, Result } from "../../../shared/api.ts";
import type { LinkOfferView, LinkResultView } from "../../../shared/linkedDevicesContract.ts";

/** A link as its Host knows it: what a cancel needs, without the link string. */
export interface OpenLink {
  readonly hostKey: string;
  readonly linkId: string;
  readonly expiresAt: string;
}

export type LinkPanelState =
  | { readonly kind: "closed" }
  | { readonly kind: "starting" }
  | { readonly kind: "waiting"; readonly offer: LinkOfferView }
  | { readonly kind: "cancelling"; readonly link: OpenLink }
  | { readonly kind: "cancelFailed"; readonly link: OpenLink; readonly message: string }
  | { readonly kind: "ended"; readonly line: string };

export interface LinkState {
  /** Each start's number: an answer for another start is not this panel's. */
  readonly attempt: number;
  readonly panel: LinkPanelState;
  /** The page is gone: nothing shows, and every link still open is cancelled. */
  readonly left: boolean;
  /** Attempts whose link a cancel closed, each until its wait answers (V-350). */
  readonly cancelled: ReadonlyArray<number>;
}

export type LinkEvent =
  | { readonly type: "start" }
  | { readonly type: "offered"; readonly attempt: number; readonly result: Result<LinkOfferView> }
  | { readonly type: "finished"; readonly attempt: number; readonly result: Result<LinkResultView> }
  | { readonly type: "cancel" }
  | { readonly type: "retry" }
  | { readonly type: "cancelled"; readonly link: OpenLink; readonly result: Result<void> }
  /** Close after the link ended, or after it expired with its cancel unconfirmed. */
  | { readonly type: "dismiss"; readonly now: number }
  | { readonly type: "leave" };

/** What the hook does after a step: ask a Host, or reload the list. */
export type LinkEffect =
  | { readonly kind: "startLink"; readonly attempt: number }
  | { readonly kind: "finishLink"; readonly attempt: number; readonly offer: LinkOfferView }
  | { readonly kind: "cancelLink"; readonly link: OpenLink }
  | { readonly kind: "linked" };

export interface LinkStep {
  readonly state: LinkState;
  readonly effects: ReadonlyArray<LinkEffect>;
}

export const initialLink: LinkState = {
  attempt: 0,
  panel: { kind: "closed" },
  left: false,
  cancelled: [],
};

const LINKED_LATE =
  "Your phone linked before the link was cancelled. Unlink it below if you didn't mean to.";

const linkOf = (offer: LinkOfferView): OpenLink => ({
  hostKey: offer.hostKey,
  linkId: offer.linkId,
  expiresAt: offer.expiresAt,
});

const endedLine = (error: IpcError) =>
  error.code === "NoRelayHost" ? error.message : `The link ended: ${error.message}`;

const same = (a: OpenLink, b: OpenLink) => a.hostKey === b.hostKey && a.linkId === b.linkId;

/** The link the panel still holds open on its Host, if any. */
export const heldLink = (panel: LinkPanelState): OpenLink | null =>
  Match.value(panel).pipe(
    Match.discriminatorsExhaustive("kind")({
      closed: () => null,
      starting: () => null,
      ended: () => null,
      waiting: ({ offer }) => linkOf(offer),
      cancelling: ({ link }) => link,
      cancelFailed: ({ link }) => link,
    })
  );

const at = (
  state: LinkState,
  panel: LinkPanelState,
  effects: ReadonlyArray<LinkEffect> = []
): LinkStep => ({
  state: { ...state, panel },
  effects,
});

const unchanged = (state: LinkState): LinkStep => ({ state, effects: [] });

/** The panel closes on a cancelled link: its wait may still answer with a device. */
const closing = (state: LinkState): LinkState => ({
  ...state,
  cancelled: [...state.cancelled, state.attempt],
});

const offered = (state: LinkState, event: Extract<LinkEvent, { type: "offered" }>): LinkStep => {
  const result = event.result;
  const mine = event.attempt === state.attempt && state.panel.kind === "starting" && !state.left;

  if (!result.ok)
    return mine ? at(state, { kind: "ended", line: endedLine(result.error) }) : unchanged(state);

  // A start given up on (Cancel, leaving, a newer start) still opened a link: cancel it.
  if (!mine) return { state, effects: [{ kind: "cancelLink", link: linkOf(result.value) }] };

  return at(state, { kind: "waiting", offer: result.value }, [
    { kind: "finishLink", attempt: state.attempt, offer: result.value },
  ]);
};

/** A cancelled link's wait answering: the Host closed a link already used, so say so (V-350). */
const finishedAfterCancel = (state: LinkState, attempt: number, ok: boolean): LinkStep => {
  const after = { ...state, cancelled: state.cancelled.filter((a) => a !== attempt) };

  if (!ok) return { state: after, effects: [] };

  return state.panel.kind === "closed"
    ? at(after, { kind: "ended", line: LINKED_LATE }, [{ kind: "linked" }])
    : { state: after, effects: [{ kind: "linked" }] };
};

const finished = (state: LinkState, event: Extract<LinkEvent, { type: "finished" }>): LinkStep => {
  const { panel } = state;

  if (state.left) return unchanged(state);

  if (state.cancelled.includes(event.attempt))
    return finishedAfterCancel(state, event.attempt, event.result.ok);

  if (event.attempt !== state.attempt) return unchanged(state);

  // A wait that failed (a lost connection, not only an expiry) may leave the link working: cancel it.
  if (panel.kind === "waiting")
    return event.result.ok
      ? at(state, { kind: "closed" }, [{ kind: "linked" }])
      : at(state, { kind: "ended", line: endedLine(event.result.error) }, [
          { kind: "cancelLink", link: linkOf(panel.offer) },
        ]);

  // The phone linked before the cancel took: say so, never "closed" with a device added unseen.
  if ((panel.kind === "cancelling" || panel.kind === "cancelFailed") && event.result.ok)
    return at(state, { kind: "ended", line: LINKED_LATE }, [{ kind: "linked" }]);

  return unchanged(state);
};

const cancelled = (
  state: LinkState,
  event: Extract<LinkEvent, { type: "cancelled" }>
): LinkStep => {
  const { panel } = state;

  if (panel.kind !== "cancelling" || !same(panel.link, event.link)) return unchanged(state);

  return event.result.ok
    ? at(closing(state), { kind: "closed" })
    : at(state, { kind: "cancelFailed", link: panel.link, message: event.result.error.message });
};

const cancel = (state: LinkState): LinkStep =>
  Match.value(state.panel).pipe(
    Match.discriminatorsExhaustive("kind")({
      closed: () => unchanged(state),
      starting: () => at({ ...state, attempt: state.attempt + 1 }, { kind: "closed" }),
      waiting: ({ offer }) =>
        at(state, { kind: "cancelling", link: linkOf(offer) }, [
          { kind: "cancelLink", link: linkOf(offer) },
        ]),
      cancelling: () => unchanged(state),
      cancelFailed: () => unchanged(state),
      ended: () => at(state, { kind: "closed" }),
    })
  );

const dismiss = (state: LinkState, now: number): LinkStep => {
  const { panel } = state;

  if (panel.kind === "ended") return at(state, { kind: "closed" });

  // An unconfirmed cancel closes only once the link can no longer be used.
  if (panel.kind === "cancelFailed" && Date.parse(panel.link.expiresAt) <= now)
    return at(closing(state), { kind: "closed" });

  return unchanged(state);
};

const leave = (state: LinkState): LinkStep => {
  const link = heldLink(state.panel);

  const effects: ReadonlyArray<LinkEffect> =
    link === null || state.panel.kind === "cancelling" ? [] : [{ kind: "cancelLink", link }];

  return at({ ...state, attempt: state.attempt + 1, left: true }, { kind: "closed" }, effects);
};

/** One step of the panel: its next state and what to do. */
export const linkStep = (state: LinkState, event: LinkEvent): LinkStep => {
  if (state.left && event.type !== "offered") return unchanged(state);

  return Match.value(event).pipe(
    Match.discriminatorsExhaustive("type")({
      start: () => {
        const busy = heldLink(state.panel) !== null || state.panel.kind === "starting";

        if (busy) return unchanged(state);
        const attempt = state.attempt + 1;

        return at({ ...state, attempt }, { kind: "starting" }, [{ kind: "startLink", attempt }]);
      },
      offered: (e) => offered(state, e),
      finished: (e) => finished(state, e),
      cancel: () => cancel(state),
      retry: () =>
        state.panel.kind === "cancelFailed"
          ? at(state, { kind: "cancelling", link: state.panel.link }, [
              { kind: "cancelLink", link: state.panel.link },
            ])
          : unchanged(state),
      cancelled: (e) => cancelled(state, e),
      dismiss: (e) => dismiss(state, e.now),
      leave: () => leave(state),
    })
  );
};

/** Whether the panel stands in for "Link a device": a link is opening, open, or being cancelled. */
export const linking = (panel: LinkPanelState) =>
  panel.kind === "starting" || heldLink(panel) !== null;

/** What the panel needs from the bridge; the hook and the Tear model pass their own. */
export interface LinkRequests {
  readonly startLink: () => Promise<Result<LinkOfferView>>;
  readonly finishLink: (offer: LinkOfferView) => Promise<Result<LinkResultView>>;
  readonly cancelLink: (link: OpenLink) => Promise<Result<void>>;
  readonly linked: () => void;
}

/** The panel's state with its effects run: one per page. */
export const createLink = (requests: LinkRequests) => {
  let state = initialLink;
  const listeners = new Set<() => void>();

  const send = (event: LinkEvent): void => {
    const step = linkStep(state, event);

    if (step.state !== state) {
      state = step.state;

      for (const listener of listeners) listener();
    }

    for (const effect of step.effects) run(effect);
  };

  const run = (effect: LinkEffect) =>
    Match.value(effect).pipe(
      Match.discriminatorsExhaustive("kind")({
        startLink: ({ attempt }) =>
          void requests.startLink().then((result) => send({ type: "offered", attempt, result })),
        finishLink: ({ attempt, offer }) =>
          void requests
            .finishLink(offer)
            .then((result) => send({ type: "finished", attempt, result })),
        cancelLink: ({ link }) =>
          void requests
            .cancelLink(link)
            .then((result) => send({ type: "cancelled", link, result })),
        linked: () => requests.linked(),
      })
    );

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    send,
  };
};

export type LinkController = ReturnType<typeof createLink>;
