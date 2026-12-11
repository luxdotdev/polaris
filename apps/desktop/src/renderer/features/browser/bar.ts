/**
 * Explicit view state (ADR 0145) for the Browser tab's toolbar (01-4): one machine per session,
 * kept outside the pane, that hears main's tab events as they fold. A URL draft and its failure
 * belong to the tab they were typed for, pick mode to its tab, and DevTools are open per tab.
 */
import type { SessionId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { BrowserTabId } from "../../../shared/browserContract.ts";
import { polaris } from "../bridge.ts";
import type { BrowserTabs } from "./model.ts";

/** What the URL bar acts on: a tab, or a tab it opens. */
export type BarTarget = BrowserTabId | "new";

/** A ↵ or a pick, by the attempt id its caller drew; a late answer counts only for its own. */
export interface Attempt<T> {
  readonly attempt: number;
  readonly on: T;
}

export interface BarContext {
  /** The + button: the bar opens a tab rather than navigating the active one. */
  readonly adding: boolean;
  readonly active: BrowserTabId | null;
  /** Tabs an agent drives: closed to user picks. */
  readonly driving: ReadonlyArray<BrowserTabId>;
  /** Typed into the bar for `on`; read only while the bar still acts on `on`. */
  readonly draft: { readonly on: BarTarget; readonly text: string } | null;
  /** The ↵ waiting on main; leaving or typing again drops it. */
  readonly sent: Attempt<BarTarget> | null;
  /** Main refused the last ↵ for this target. */
  readonly failed: BarTarget | null;
  readonly picking: Attempt<BrowserTabId> | null;
  readonly devtools: ReadonlyArray<BrowserTabId>;
}

/** Main's tabs as they stand after a fold: which is active, which exist, which an agent drives. */
export interface TabsSeen {
  readonly active: BrowserTabId | null;
  readonly ids: ReadonlyArray<BrowserTabId>;
  readonly driving: ReadonlyArray<BrowserTabId>;
}

export type BarEvent =
  | ({ readonly type: "tabs" } & TabsSeen)
  | { readonly type: "add" }
  | { readonly type: "edit"; readonly text: string }
  | { readonly type: "leave" }
  | { readonly type: "submit"; readonly attempt: number }
  | { readonly type: "answered"; readonly attempt: number; readonly ok: boolean }
  | { readonly type: "pick.start"; readonly tabId: BrowserTabId; readonly attempt: number }
  | { readonly type: "pick.end"; readonly attempt: number }
  | { readonly type: "pick.cancel" }
  | { readonly type: "devtools"; readonly tabId: BrowserTabId };

export const targetOf = (c: Pick<BarContext, "adding" | "active">): BarTarget =>
  c.adding || c.active === null ? "new" : c.active;

const INITIAL: BarContext = {
  adding: false,
  active: null,
  driving: [],
  draft: null,
  sent: null,
  failed: null,
  picking: null,
  devtools: [],
};

/** A draft and a failure survive only while the bar still acts on what they were for. */
const keepFor = (c: BarContext): BarContext => {
  const target = targetOf(c);

  return {
    ...c,
    draft: c.draft?.on === target ? c.draft : null,
    failed: c.failed === target ? c.failed : null,
  };
};

const HANDLED = {};

export const barMachine = createMachine({
  id: "browserBar",
  schemas: {
    context: types<BarContext>(),
    events: {
      tabs: types<TabsSeen>(),
      add: types<Record<string, never>>(),
      edit: types<{ readonly text: string }>(),
      leave: types<Record<string, never>>(),
      submit: types<{ readonly attempt: number }>(),
      answered: types<{ readonly attempt: number; readonly ok: boolean }>(),
      "pick.start": types<{ readonly tabId: BrowserTabId; readonly attempt: number }>(),
      "pick.end": types<{ readonly attempt: number }>(),
      "pick.cancel": types<Record<string, never>>(),
      devtools: types<{ readonly tabId: BrowserTabId }>(),
    },
    emitted: {
      cancelPick: types<{ readonly tabId: BrowserTabId }>(),
      devtools: types<{ readonly tabId: BrowserTabId; readonly open: boolean }>(),
    },
  },
  context: INITIAL,
  initial: "open",
  states: {
    open: {
      on: {
        tabs: ({ context, event }, enq) => {
          const tabId = context.picking?.on ?? null;
          // Main ends a pick in a tab it hides or closes; one an agent takes is ended here.
          const left = tabId !== null && tabId !== event.active;
          const taken = tabId !== null && event.driving.includes(tabId);

          if (tabId !== null && taken && !left) enq.emit({ type: "cancelPick", tabId });

          return {
            context: keepFor({
              ...context,
              active: event.active,
              driving: event.driving,
              picking: left || taken ? null : context.picking,
              devtools: context.devtools.filter((id) => event.ids.includes(id)),
            }),
          };
        },
        add: ({ context }) => ({ context: keepFor({ ...context, adding: true }) }),
        edit: ({ context, event }) => ({
          context: {
            ...context,
            draft: { on: targetOf(context), text: event.text },
            sent: null,
            failed: null,
          },
        }),
        // Blur, esc, or a ↵ main took: the bar shows the tab again, clean, and waits on nothing.
        leave: ({ context }) => ({
          context: { ...context, adding: false, draft: null, sent: null, failed: null },
        }),
        // ↵ sends the draft typed for what the bar acts on now.
        submit: ({ context, event }) =>
          context.draft === null
            ? HANDLED
            : { context: { ...context, sent: { attempt: event.attempt, on: context.draft.on } } },
        // Only the ↵ still waited on is answered; its failure marks the bar only while it acts on it.
        answered: ({ context, event }) => {
          const { sent } = context;

          if (sent === null || sent.attempt !== event.attempt) return HANDLED;
          const here = sent.on === targetOf(context);

          if (!here) return { context: { ...context, sent: null } };

          return event.ok
            ? { context: { ...context, adding: false, draft: null, sent: null, failed: null } }
            : { context: { ...context, sent: null, failed: sent.on } };
        },
        "pick.start": ({ context, event }) =>
          event.tabId === context.active && !context.driving.includes(event.tabId)
            ? { context: { ...context, picking: { attempt: event.attempt, on: event.tabId } } }
            : HANDLED,
        "pick.end": ({ context, event }) =>
          context.picking?.attempt === event.attempt
            ? { context: { ...context, picking: null } }
            : HANDLED,
        "pick.cancel": ({ context }, enq) => {
          if (context.picking === null) return HANDLED;
          enq.emit({ type: "cancelPick", tabId: context.picking.on });

          return { context: { ...context, picking: null } };
        },
        devtools: ({ context, event }, enq) => {
          const open = !context.devtools.includes(event.tabId);

          enq.emit({ type: "devtools", tabId: event.tabId, open });

          return {
            context: {
              ...context,
              devtools: open
                ? [...context.devtools, event.tabId]
                : context.devtools.filter((id) => id !== event.tabId),
            },
          };
        },
      },
    },
  },
});

export type BarSnapshot = ReturnType<typeof barMachine.resolveState>;

/** What a step asks of main. */
export type BarEmitted =
  | { readonly type: "cancelPick"; readonly tabId: BrowserTabId }
  | { readonly type: "devtools"; readonly tabId: BrowserTabId; readonly open: boolean };

// The machine's `schemas.emitted` don't reach `EmittedFrom`: `isEmitted` narrows each one.
export const bars = createMachineStore(barMachine);

const isEmitted = (event: { readonly type: string }): event is BarEmitted =>
  event.type === "cancelPick" || event.type === "devtools";

export interface BarAt {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

const keyOf = ({ hostKey, sessionId }: BarAt) => `${hostKey}\u0000${sessionId}`;

/** Steps the session's bar and runs what it asked of main. */
export const stepBar = (at: BarAt, event: BarEvent) => {
  for (const effect of bars.step(keyOf(at), event).emitted) {
    if (!isEmitted(effect)) continue;
    const onTab = { ...at, tabId: effect.tabId };

    if (effect.type === "cancelPick") void polaris().request("browser.cancelPick", onTab);
    else void polaris().request("browser.devtools", { ...onTab, open: effect.open });
  }
};

let attempts = 0;

const contextOf = (at: BarAt) => bars.get(keyOf(at)).context;

/** ↵: the draft and the target it was typed for, under a fresh attempt; null with no draft. */
export const submitBar = (at: BarAt) => {
  const attempt = ++attempts;

  stepBar(at, { type: "submit", attempt });
  const { sent, draft } = contextOf(at);

  return sent?.attempt === attempt && draft !== null
    ? { attempt, on: sent.on, text: draft.text }
    : null;
};

/** The ↵ the session's bar still waits on, if it is `attempt`. */
export const stillSent = (at: BarAt, attempt: number) => contextOf(at).sent?.attempt === attempt;

/** Starts pick mode in `tabId` under a fresh attempt; null when the bar refuses it (a driven tab). */
export const startPick = (at: BarAt, tabId: BrowserTabId) => {
  const attempt = ++attempts;

  stepBar(at, { type: "pick.start", tabId, attempt });

  return contextOf(at).picking?.attempt === attempt ? attempt : null;
};

export const useBar = (at: BarAt): BarContext =>
  useSyncExternalStore(bars.subscribe, () => bars.get(keyOf(at))).context;

/** What the bar hears of main's tabs after a fold. */
export const tabsSeen = (tabs: BrowserTabs): BarEvent => ({
  type: "tabs",
  active: tabs.active,
  ids: tabs.tabs.map((t) => t.tabId),
  driving: tabs.tabs.flatMap((t) => (t.agentDriving ? [t.tabId] : [])),
});
