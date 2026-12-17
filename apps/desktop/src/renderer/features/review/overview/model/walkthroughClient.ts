/** The walkthrough's actions this Client may take (ENG-1705). */
import type { WalkthroughActions } from "../ui/Walkthrough.tsx";

/**
 * Without Desktop App only RPCs (the Web App): no Stop, no Reviewer settings, and Retry runs the
 * risk summary again rather than the walkthrough alone.
 */
export const walkthroughActionsFor = (
  actions: WalkthroughActions,
  localHostRpcs: boolean
): WalkthroughActions =>
  localHostRpcs ? actions : { ...actions, onStop: null, onRetry: actions.onRun, onOtherHost: null };
