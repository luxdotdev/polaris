/**
 * How the root stack presents its pushed screens (ADR 0145). Pure, so it is tested: a screen that
 * names no presentation turns modal once a sheet is below it (native-stack's `getModalRouteKeys`).
 */

/** Every pushed screen is a card, even when it lands while a sheet is still presented below it. */
export const ROOT_SCREEN_OPTIONS = { headerShown: false, presentation: "card" } as const;

/** A thread that takes a new agent session's place appears at once: only the rise moves. */
export const threadOptions = (rises: boolean) => ({
  presentation: "card" as const,
  animation: rises ? ("none" as const) : ("default" as const),
});
