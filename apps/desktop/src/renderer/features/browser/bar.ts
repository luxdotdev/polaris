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

export interface BarContext {
  /** The + button: the bar opens a tab rather than navigating the active one. */
  readonly adding: boolean;
  readonly active: BrowserTabId | null;
  /** Typed into the bar for `on`; read only while the bar still acts on `on`. */
  readonly draft: { readonly on: BarTarget; readonly text: string } | null;
  /** Main refused the last ↵ for this target. */
  readonly failed: BarTarget | null;
  readonly picking: BrowserTabId | null;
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
  | { readonly type: "answered"; readonly on: BarTarget; readonly ok: boolean }
  | { readonly type: "pick.start"; readonly tabId: BrowserTabId }
  | { readonly type: "pick.end"; readonly tabId: BrowserTabId }
  | { readonly type: "devtools"; readonly tabId: BrowserTabId };

export const targetOf = (c: Pick<BarContext, "adding" | "active">): BarTarget =>
  c.adding || c.active === null ? "new" : c.active;

const INITIAL: BarContext = {
  adding: false,
  active: null,
  draft: null,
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
      answered: types<{ readonly on: BarTarget; readonly ok: boolean }>(),
      "pick.start": types<{ readonly tabId: BrowserTabId }>(),
      "pick.end": types<{ readonly tabId: BrowserTabId }>(),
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
          const { picking } = context;
          // Main ends a pick in a tab it hides or closes; one an agent takes is ended here.
          const left = picking !== null && picking !== event.active;
          const taken = picking !== null && event.driving.includes(picking);

          if (picking !== null && taken && !left) enq.emit({ type: "cancelPick", tabId: picking });

          return {
            context: keepFor({
              ...context,
              active: event.active,
              picking: left || taken ? null : picking,
              devtools: context.devtools.filter((id) => event.ids.includes(id)),
            }),
          };
        },
        add: ({ context }) => ({ context: keepFor({ ...context, adding: true }) }),
        edit: ({ context, event }) => ({
          context: { ...context, draft: { on: targetOf(context), text: event.text }, failed: null },
        }),
        // Blur, esc, or a ↵ main took: the bar shows the tab again, clean.
        leave: ({ context }) => ({
          context: { ...context, adding: false, draft: null, failed: null },
        }),
        // An answer counts only while the bar still acts on what it was sent for.
        answered: ({ context, event }) => {
          if (event.on !== targetOf(context)) return HANDLED;

          return event.ok
            ? { context: { ...context, adding: false, draft: null, failed: null } }
            : { context: { ...context, failed: event.on } };
        },
        "pick.start": ({ context, event }) =>
          event.tabId === context.active
            ? { context: { ...context, picking: event.tabId } }
            : HANDLED,
        "pick.end": ({ context, event }) =>
          context.picking === event.tabId ? { context: { ...context, picking: null } } : HANDLED,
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

/** What the session's URL bar acts on now. */
export const barTarget = (at: BarAt): BarTarget => targetOf(bars.get(keyOf(at)).context);

export const useBar = (at: BarAt): BarContext =>
  useSyncExternalStore(bars.subscribe, () => bars.get(keyOf(at))).context;

/** What the bar hears of main's tabs after a fold. */
export const tabsSeen = (tabs: BrowserTabs): BarEvent => ({
  type: "tabs",
  active: tabs.active,
  ids: tabs.tabs.map((t) => t.tabId),
  driving: tabs.tabs.flatMap((t) => (t.agentDriving ? [t.tabId] : [])),
});
