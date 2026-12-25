/**
 * A popped-out Browser window's shortcuts, a browser's own. Main reads them from
 * `before-input-event`, so they work with the focus in the bar or in the page.
 */
export type WindowKey =
  | "close"
  | "reload"
  | "hardReload"
  | "back"
  | "forward"
  | "address"
  | "newTab";

/** The fields of Electron's `before-input-event` input that the shortcuts read. */
export interface KeyPress {
  readonly type: string;
  /** The physical key, as `KeyboardEvent.code`. */
  readonly code: string;
  readonly alt: boolean;
  readonly control: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

const WITH_COMMAND = new Map<string, WindowKey>([
  ["KeyW", "close"],
  ["KeyR", "reload"],
  ["KeyL", "address"],
  ["KeyT", "newTab"],
]);

const MAC_HISTORY = new Map<string, WindowKey>([
  ["BracketLeft", "back"],
  ["BracketRight", "forward"],
]);

const ALT_HISTORY = new Map<string, WindowKey>([
  ["ArrowLeft", "back"],
  ["ArrowRight", "forward"],
]);

/** What a key press asks of the window, or null for the page's own. */
export const windowKeyOf = (press: KeyPress, mac: boolean): WindowKey | null => {
  if (press.type !== "keyDown") return null;

  const { alt, code, shift } = press;
  const command = mac ? press.meta && !press.control : press.control && !press.meta;

  if (command && !alt) {
    if (shift) return code === "KeyR" ? "hardReload" : null;

    return WITH_COMMAND.get(code) ?? (mac ? (MAC_HISTORY.get(code) ?? null) : null);
  }

  return !mac && alt && !press.control && !press.meta && !shift
    ? (ALT_HISTORY.get(code) ?? null)
    : null;
};
