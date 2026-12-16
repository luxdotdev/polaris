/**
 * Reduce Transparency as one shared setting (ENG-1660): unknown until the native read answers, and
 * a live change always beats a read that was still in flight when it arrived.
 */

export interface ReduceTransparencySource {
  readonly read: () => Promise<boolean>;
  /** Subscribes to live changes; returns the unsubscribe. */
  readonly listen: (onChange: (enabled: boolean) => void) => () => void;
}

export interface ReduceTransparencyStore {
  readonly subscribe: (listener: () => void) => () => void;
  /** `undefined` until known; a failed read counts as on, so the chrome stays plain. */
  readonly snapshot: () => boolean | undefined;
}

export const reduceTransparencyStore = (
  source: ReduceTransparencySource
): ReduceTransparencyStore => {
  const listeners = new Set<() => void>();
  let value: boolean | undefined;
  let started = false;
  let live = false;

  const set = (next: boolean) => {
    if (next === value) return;

    value = next;

    for (const listener of listeners) listener();
  };

  const start = () => {
    started = true;
    source.listen((enabled) => {
      live = true;
      set(enabled);
    });

    source.read().then(
      (enabled) => {
        if (!live) set(enabled);
      },
      () => {
        if (!live) set(true);
      }
    );
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);

      if (!started) start();

      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => value,
  };
};
