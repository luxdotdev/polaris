/** Separate from the cookie rotation lock: an open tab must still be able to renew its statement. */
export type RequestTabLock = (
  name: string,
  options: { readonly ifAvailable: true },
  hold: (lock: Pick<Lock, "name"> | null) => Promise<void>
) => Promise<void>;

/** The browser also releases the lock if the document goes away without running cleanup. */
export const reserveRelayTab = (request: RequestTabLock) => {
  const acquired = Promise.withResolvers<(() => void) | null>();
  const closed = Promise.withResolvers<void>();

  void request("polaris-web-relay", { ifAvailable: true }, async (lock) => {
    if (lock === null) return acquired.resolve(null);
    acquired.resolve(closed.resolve);
    await closed.promise;
  }).catch(acquired.reject);

  return acquired.promise;
};
