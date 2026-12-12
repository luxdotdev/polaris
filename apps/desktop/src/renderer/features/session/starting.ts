/**
 * Sessions this app just started or forked whose Host list hasn't folded them yet (11-4): until
 * it does, their Intent column says loading rather than "no longer on" the Host.
 */
const starting = new Set<string>();

const keyOf = (hostKey: string, sessionId: string) => `${hostKey}/${sessionId}`;

/** This app asked the Host to create `sessionId`; call before showing it. */
export const markStarting = (hostKey: string, sessionId: string) => {
  starting.add(keyOf(hostKey, sessionId));
};

/** The Host's list has it now: from here on, leaving the list means it's gone. */
export const settleStarting = (hostKey: string, sessionId: string) => {
  starting.delete(keyOf(hostKey, sessionId));
};

export const isStarting = (hostKey: string, sessionId: string) =>
  starting.has(keyOf(hostKey, sessionId));

/** For tests: forget every mark. */
export const clearStarting = () => starting.clear();
