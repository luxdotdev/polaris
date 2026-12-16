/** Opening a request from the needs you sheet (MX-H). */
import type { MenuAction } from "../menus/model.ts";
import type { Route } from "../navigation/route.ts";

export interface InboxExit {
  readonly close: () => void;
  /** Pushes a Route unless it is the screen already in front (`Navigation.show`). */
  readonly show: (route: Route) => void;
}

/**
 * The sheet closes and the request's thread is in front: opened, or left alone when the sheet was
 * opened over that same thread.
 */
export const openRequest = (
  exit: InboxExit,
  request: { readonly hostId: string; readonly sessionId: string }
): void => {
  exit.close();
  exit.show({ screen: "thread", hostId: request.hostId, sessionId: request.sessionId });
};

/**
 * A long-press menu's choice in the sheet: Open agent session leaves as a tap on the request does,
 * and every other choice runs as it does anywhere.
 */
export const menuInSheet =
  (exit: InboxExit, run: (action: MenuAction) => void) =>
  (action: MenuAction): void => {
    if (action.kind === "open-session") openRequest(exit, action);
    else run(action);
  };
