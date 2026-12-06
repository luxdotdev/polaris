/**
 * Which tab Output shows for an Agent Session, as an XState statechart used as a pure decider:
 * one state per tab, and the kept Subagent over it in the context. `home` is the session's own
 * first tab: a Lead's Constellation, otherwise Changes (`shownTab` resolves it).
 */
import { Schema } from "effect";
import { createMachine, types } from "xstate";

export const FRONT_TABS = [
  "home",
  "changes",
  "constellation",
  "logbook",
  "data",
  "traces",
  "browser",
  "simulator",
  "aside",
] as const;

export const FrontTab = Schema.Literals(FRONT_TABS);

export type FrontTab = typeof FrontTab.Type;

/** A tool an agent opens on its own: Output's Browser and Simulator tabs. */
export const AgentTool = Schema.Literals(["browser", "simulator"]);

export type AgentTool = typeof AgentTool.Type;

export interface KeptSubagent {
  readonly id: string;
  /** The tab follows the newest running Subagent. */
  readonly follow: boolean;
  /** Opened at its report: the pane scrolls there once. */
  readonly report: boolean;
}

const standard = Schema.toStandardSchemaV1;

export const frontEventSchemas = {
  /** The user (or a shortcut) picks a tab: it replaces whatever was shown, a Subagent too. */
  pick: standard(Schema.Struct({ tab: FrontTab })),
  "subagent.show": standard(
    Schema.Struct({ id: Schema.String, follow: Schema.Boolean, report: Schema.Boolean })
  ),
  "subagent.close": standard(Schema.Struct({})),
  /** ↓'s list previews a Subagent over the tab; null ends the preview, showing what was there. */
  "subagent.preview": standard(Schema.Struct({ id: Schema.NullOr(Schema.String) })),
  "subagent.reportShown": standard(Schema.Struct({})),
  /**
   * An agent opened the Browser or a Simulator. Shown already: nothing. Output open on another
   * tab, or closed by the user: a dot. Otherwise Output opens on it.
   */
  "agent.opened": standard(
    Schema.Struct({ tool: AgentTool, panelOpen: Schema.Boolean, heldClosed: Schema.Boolean })
  ),
};

type Schemas = typeof frontEventSchemas;

export type FrontEvent = {
  [K in keyof Schemas]: { readonly type: K } & Schemas[K]["Type"];
}[keyof Schemas];

interface Context {
  readonly subagent: KeptSubagent | null;
  /** The Subagent ↓'s list previews, over the kept one and the tab; null when none. */
  readonly preview: string | null;
}

const HANDLED = {};

const tab = (id: FrontTab) => ({ id });

export const frontMachine = createMachine({
  id: "outputFront",
  schemas: {
    context: types<Context>(),
    events: frontEventSchemas,
    emitted: {
      dot: types<{ tool: AgentTool }>(),
      offer: types<Record<string, never>>(),
    },
  },
  context: { subagent: null, preview: null },
  initial: "home",
  on: {
    pick: ({ event }) => ({ target: `#${event.tab}`, context: { subagent: null, preview: null } }),
    "subagent.show": ({ event }) => ({
      context: {
        subagent: { id: event.id, follow: event.follow, report: event.report },
        preview: null,
      },
    }),
    "subagent.close": ({ context }) =>
      context.subagent === null ? HANDLED : { context: { ...context, subagent: null } },
    "subagent.preview": ({ context, event }) =>
      context.preview === event.id ? HANDLED : { context: { ...context, preview: event.id } },
    "subagent.reportShown": ({ context }) =>
      context.subagent?.report !== true
        ? HANDLED
        : { context: { ...context, subagent: { ...context.subagent, report: false } } },
    "agent.opened": ({ context, event, value }, enq) => {
      const shown = value === event.tool && context.subagent === null && context.preview === null;

      if (event.panelOpen && shown) return HANDLED;

      if (event.panelOpen || event.heldClosed) {
        enq.emit({ type: "dot", tool: event.tool });

        return HANDLED;
      }

      enq.emit({ type: "offer" });

      return { target: `#${event.tool}`, context: { subagent: null, preview: null } };
    },
  },
  states: {
    home: tab("home"),
    changes: tab("changes"),
    constellation: tab("constellation"),
    logbook: tab("logbook"),
    data: tab("data"),
    traces: tab("traces"),
    browser: tab("browser"),
    simulator: tab("simulator"),
    aside: tab("aside"),
  },
});

export type FrontSnapshot = ReturnType<typeof frontMachine.resolveState>;

/** The tabs a session can show now; the Browser, Changes and the Aside always can. */
export interface FrontAvailable {
  /** The session leads a Constellation: home is its Constellation tab, and the Logbook exists. */
  readonly lead: boolean;
  readonly data: boolean;
  readonly traces: boolean;
  readonly simulator: boolean;
}

export type ShownTab = Exclude<FrontTab, "home">;

const available = (tab: ShownTab, can: FrontAvailable): boolean => {
  if (tab === "constellation" || tab === "logbook") return can.lead;

  if (tab === "data" || tab === "traces" || tab === "simulator") return can[tab];

  return true;
};

/** The tab on screen for `tab`: home, or a tab the session can't show now, is its first tab. */
export const shownTab = (tab: FrontTab, can: FrontAvailable): ShownTab => {
  const home: ShownTab = can.lead ? "constellation" : "changes";

  return tab === "home" || !available(tab, can) ? home : tab;
};
