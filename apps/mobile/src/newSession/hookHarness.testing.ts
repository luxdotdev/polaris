/**
 * Runs hooks and components without a renderer: a test mocks `react` with `fakeReact`, then
 * `mount`s a function, which renders again on each state change and runs its effects, as React does.
 */
import * as React from "react";

type Effect = () => void | (() => void);

interface Instance {
  readonly slots: unknown[];
  index: number;
  phase: "idle" | "render" | "commit";
  dirty: boolean;
  queued: Array<() => void>;
  readonly render: () => void;
}

let current: Instance | null = null;

const instance = (): Instance => {
  if (current === null) throw new Error("A hook ran outside a mounted function");

  return current;
};

/** The hook's slot in this render, made by `init` on the first. */
const slot = <T extends object>(init: () => T): T => {
  const me = instance();
  const index = me.index;

  me.index += 1;

  if (me.slots.length <= index) me.slots[index] = init();

  // SAFETY: a slot keeps the shape its first render gave it; hooks run in the same order.
  return me.slots[index] as T;
};

const changed = (was: ReadonlyArray<unknown> | null, deps: ReadonlyArray<unknown> | undefined) =>
  was === null ||
  deps === undefined ||
  was.length !== deps.length ||
  was.some((value, i) => !Object.is(value, deps[i]));

const schedule = (me: Instance) => {
  if (me.phase === "idle") me.render();
  else me.dirty = true;
};

/** React's rule: a function given as state is an initializer or an updater, never the value. */
const resolve = <T>(given: T | ((was: T) => T), was: T): T =>
  given instanceof Function ? given(was) : given;

interface StateSlot<T> {
  value: T;
  readonly set: (next: T | ((was: T) => T)) => void;
}

const useState = <T>(init: T | (() => T)) => {
  const me = instance();

  const state = slot((): StateSlot<T> => {
    const box: StateSlot<T> = {
      value: init instanceof Function ? init() : init,
      set: (next) => {
        const value = resolve(next, box.value);

        if (Object.is(value, box.value)) return;
        box.value = value;
        schedule(me);
      },
    };

    return box;
  });

  return [state.value, state.set] as const;
};

interface EffectSlot {
  deps: ReadonlyArray<unknown> | null;
  cleanup: void | (() => void);
}

const useEffect = (effect: Effect, deps?: ReadonlyArray<unknown>) => {
  const me = instance();
  const state = slot((): EffectSlot => ({ deps: null, cleanup: undefined }));

  if (!changed(state.deps, deps)) return;

  me.queued.push(() => {
    state.deps = deps ?? null;
    state.cleanup?.();
    state.cleanup = effect();
  });
};

interface MemoSlot<T> {
  deps: ReadonlyArray<unknown> | null;
  value: T | null;
}

const memo = <T>(make: () => T, deps: ReadonlyArray<unknown>): T => {
  const state = slot((): MemoSlot<T> => ({ deps: null, value: null }));

  if (state.value === null || changed(state.deps, deps)) {
    state.value = make();
    state.deps = deps;
  }

  return state.value;
};

interface StoreSlot {
  subscribed: ((listener: () => void) => () => void) | null;
}

const useSyncExternalStore = <T>(
  subscribe: (listener: () => void) => () => void,
  snapshot: () => T
) => {
  const me = instance();
  const state = slot((): StoreSlot => ({ subscribed: null }));

  if (state.subscribed !== subscribe) {
    state.subscribed = subscribe;
    subscribe(() => schedule(me));
  }

  return snapshot();
};

export const fakeReact = {
  ...React,
  useState,
  useEffect,
  useLayoutEffect: useEffect,
  useMemo: memo,
  useCallback: <T>(fn: T, deps: ReadonlyArray<unknown>) => memo(() => fn, deps),
  useRef: <T>(value: T) => slot(() => ({ current: value })),
  useSyncExternalStore,
};

export interface Mounted<T> {
  /** What the function returned on its latest render. */
  readonly current: () => T;
  /** Renders again, as a parent's new props would. */
  readonly rerender: () => void;
  /** Lets pending promises settle, and the renders they cause run. */
  readonly settle: () => Promise<void>;
}

/** Renders `fn` now and again whenever its state changes. */
export const mount = <T>(fn: () => T): Mounted<T> => {
  let latest: { readonly value: T } | null = null;

  const me: Instance = {
    slots: [],
    index: 0,
    phase: "idle",
    dirty: false,
    queued: [],
    render: () => {
      for (let pass = 0; pass === 0 || me.dirty; pass += 1) {
        if (pass > 50) throw new Error("It rendered over 50 times without settling");
        me.dirty = false;
        me.queued = [];
        me.index = 0;
        me.phase = "render";
        const outer = current;

        current = me;

        try {
          latest = { value: fn() };
        } finally {
          current = outer;
        }

        me.phase = "commit";

        for (const run of me.queued) run();
        me.phase = "idle";
      }
    },
  };

  me.render();

  return {
    current: () => {
      if (latest === null) throw new Error("It never rendered");

      return latest.value;
    },
    rerender: () => me.render(),
    settle: async () => {
      for (let i = 0; i < 10; i += 1) await new Promise((done) => setTimeout(done, 0));
    },
  };
};
