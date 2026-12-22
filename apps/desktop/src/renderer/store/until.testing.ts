/** Waits on the store itself for tests over the real frame queue; the test's timeout is the bound. */
import type { AppState, AppStore } from "./store.ts";

export const until = (store: AppStore, ready: (state: AppState) => boolean) =>
  new Promise<void>((resolve) => {
    const check = (state: AppState) => {
      if (!ready(state)) return;
      off();
      resolve();
    };

    const off = store.subscribe(check);

    check(store.getState());
  });
