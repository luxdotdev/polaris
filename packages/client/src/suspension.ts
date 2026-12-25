/**
 * Telling silence from sleep. A phone suspends its apps, and overdue timers fire on waking before
 * anything that arrived meanwhile is read, so a wait that ends late proves nothing (ADR 0167).
 */

/** A wait that ends this much late slept with its app: what it waited for may be unread still. */
export const OVERSLEPT_MS = 1_000;

/** Whether a wait of `ms` begun at `since` ends late enough for the app to have been suspended. */
export const overslept = (since: number, ms: number) => Date.now() - since >= ms + OVERSLEPT_MS;
