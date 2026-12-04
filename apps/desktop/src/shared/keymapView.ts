/** The View menu's commands: the eight views, the output rail, and word wrap; part of KEYMAP. */
import type { KeyBinding } from "./keymap.ts";
import type { KeyPlatform } from "./chord.ts";
import { VIEW_IDS, viewPosition, type ViewId, type ViewsSetting } from "./views.ts";

export type ViewCommandId =
  | "view.orchestrate"
  | "view.review"
  | "view.edit"
  | "view.data"
  | "view.traces"
  | "view.requests"
  | "view.vulnerabilities"
  | "view.exposure"
  | "view.output"
  | "view.wordWrap";

/** The id the menu's Word wrap checkbox runs; it is drawn by menuTemplate, not from `menu`. */
export const WORD_WRAP: ViewCommandId = "view.wordWrap";

export const VIEW_BINDINGS: ReadonlyArray<KeyBinding> = [
  {
    id: "view.orchestrate",
    title: "Orchestrate",
    keys: ["CmdOrCtrl+1"],
    menu: "View",
    palette: { group: "app", title: "Go to Orchestrate", keywords: ["view", "mode"] },
  },
  {
    id: "view.review",
    title: "Review",
    keys: ["CmdOrCtrl+2"],
    menu: "View",
    palette: { group: "app", title: "Go to Review", keywords: ["view", "mode", "diff"] },
  },
  {
    id: "view.edit",
    title: "Edit",
    keys: ["CmdOrCtrl+3"],
    menu: "View",
    palette: { group: "app", title: "Go to Edit", keywords: ["view", "mode", "editor"] },
  },
  {
    id: "view.data",
    title: "Data",
    keys: ["CmdOrCtrl+4"],
    menu: "View",
    palette: {
      group: "app",
      title: "Go to Data",
      keywords: ["view", "mode", "database", "sql", "query", "table"],
    },
  },
  {
    id: "view.traces",
    title: "Traces",
    keys: ["CmdOrCtrl+5"],
    menu: "View",
    palette: {
      group: "app",
      title: "Go to Traces",
      keywords: ["view", "mode", "trace", "span", "otel", "opentelemetry", "waterfall"],
    },
  },
  {
    id: "view.requests",
    title: "Requests",
    keys: ["CmdOrCtrl+6"],
    menu: "View",
    palette: {
      group: "app",
      title: "Go to Requests",
      keywords: ["view", "mode", "http", "rest", "api", "send", "curl", "postman"],
    },
  },
  {
    id: "view.vulnerabilities",
    title: "Vulnerabilities",
    keys: [],
    menu: "View",
    palette: {
      group: "app",
      title: "Go to Vulnerabilities",
      keywords: ["view", "mode", "security", "sweep", "finding"],
    },
  },
  {
    id: "view.exposure",
    title: "Exposure",
    keys: [],
    menu: "View",
    palette: {
      group: "app",
      title: "Go to Exposure",
      keywords: ["view", "mode", "security", "routes", "service", "probe", "public"],
    },
  },
  {
    id: "view.output",
    title: "Show or hide output",
    keys: ["CmdOrCtrl+Alt+B"],
    menu: "View",
    palette: { group: "workspace", keywords: ["changes", "diff", "panel", "rail"] },
  },
  {
    id: WORD_WRAP,
    title: "Word wrap",
    keys: ["Alt+Z"],
    palette: {
      group: "app",
      title: "Toggle word wrap",
      keywords: ["wrap", "lines", "long", "soft wrap", "diff", "editor"],
    },
  },
];

/** Each view's command: the palette and menu open hidden views too. */
export const VIEW_COMMANDS: Readonly<Record<ViewId, ViewCommandId>> = {
  orchestrate: "view.orchestrate",
  review: "view.review",
  edit: "view.edit",
  data: "view.data",
  traces: "view.traces",
  requests: "view.requests",
  vulnerabilities: "view.vulnerabilities",
  exposure: "view.exposure",
};

const VIEW_OF = new Map<string, ViewId>(VIEW_IDS.map((view) => [VIEW_COMMANDS[view], view]));

/** The view a command opens, if it is one of the eight. */
export const viewOfCommand = (id: string): ViewId | undefined => VIEW_OF.get(id);

/** ⌘1–⌘9 (Alt on Windows and Linux) by place in the visible switch; a hidden view has none. */
export const positionalViewKeys = (
  view: ViewId,
  views: ViewsSetting,
  platform: KeyPlatform
): ReadonlyArray<string> => {
  const at = viewPosition(views, view);

  if (at === null || at > 8) return [];

  return [`${platform === "mac" ? "CmdOrCtrl" : "Alt"}+${at + 1}`];
};
