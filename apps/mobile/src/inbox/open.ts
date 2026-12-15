/** Opening a request from the needs you sheet (MX-H). */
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
