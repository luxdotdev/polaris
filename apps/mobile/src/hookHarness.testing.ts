/**
 * Runs hooks and components without a renderer: `mount` renders a function, again on each state
 * change, and runs its effects, as React does. It stands where a renderer does, as the dispatcher
 * React's own hooks call, so a test mocks nothing of `react`.
 * Tests only: Metro resolves every `*.testing.ts` to an empty module in a release bundle.
 */
import * as React from "react";

type Effect = () => void | (() => void);

interface Instance {
  readonly slots: unknown[];
  index: number;
  phase: "idle" | "render" | "commit" | "unmounted";
  dirty: boolean;
  queued: Array<() => void>;
  /** What unmounting runs: each effect's latest cleanup and each store's unsubscribe. */
  readonly cleanups: Array<() => void>;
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
  if (me.phase === "unmounted") return;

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

  const state = slot((): EffectSlot => {
    const made: EffectSlot = { deps: null, cleanup: undefined };

    me.cleanups.push(() => made.cleanup?.());

    return made;
  });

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
  stop: () => void;
}

const useSyncExternalStore = <T>(
  subscribe: (listener: () => void) => () => void,
  snapshot: () => T
) => {
  const me = instance();

  const state = slot((): StoreSlot => {
    const made: StoreSlot = { subscribed: null, stop: () => undefined };

    me.cleanups.push(() => made.stop());

    return made;
  });

  if (state.subscribed !== subscribe) {
    state.stop();
    state.subscribed = subscribe;
    state.stop = subscribe(() => schedule(me));
  }

  return snapshot();
};

/** A context's value as its Provider last set it, else its default, as a renderer reads it. */
const useContext = <T>(context: React.Context<T>): T =>
  // SAFETY: react 19.3.0 (pinned) keeps a context's current value in `_currentValue`.
  (context as React.Context<T> & { readonly _currentValue: T })._currentValue;

let ids = 0;

const useId = () => slot(() => ({ id: `test-id-${(ids += 1)}` })).id;

/** What React's hooks call while a mounted function renders; a hook left out here throws. */
const dispatcher = {
  useState,
  useContext,
  useId,
  useEffect,
  useLayoutEffect: useEffect,
  useMemo: memo,
  useCallback: <T>(fn: T, deps: ReadonlyArray<unknown>) => memo(() => fn, deps),
  useRef: <T>(value: T) => slot(() => ({ current: value })),
  useSyncExternalStore,
};

const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";

// SAFETY: react 19.3.0 (pinned) exports this for its renderers; `H` is the dispatcher in use.
const { [INTERNALS]: internals } = React as typeof React & {
  readonly [INTERNALS]: { H: typeof dispatcher | null };
};

export interface Mounted<T> {
  /** What the function returned on its latest render. */
  readonly current: () => T;
  /** Renders again, as a parent's new props would. */
  readonly rerender: () => void;
  /** Runs every cleanup; a state change after it renders nothing. */
  readonly unmount: () => void;
  /** Lets pending promises settle, and the renders they cause run. */
  readonly settle: () => Promise<void>;
}

/** What `fn` returns, run once where hooks work: a component's own render, unmounted. */
export const rendered = <T>(fn: () => T): T => mount(fn).current();

/** Renders `fn` now and again whenever its state changes. */
export const mount = <T>(fn: () => T): Mounted<T> => {
  let latest: { readonly value: T } | null = null;

  const me: Instance = {
    slots: [],
    index: 0,
    phase: "idle",
    dirty: false,
    queued: [],
    cleanups: [],
    render: () => {
      for (let pass = 0; pass === 0 || me.dirty; pass += 1) {
        if (pass > 50) throw new Error("It rendered over 50 times without settling");
        me.dirty = false;
        me.queued = [];
        me.index = 0;
        me.phase = "render";
        const outer = current;
        const outerDispatcher = internals.H;

        current = me;
        internals.H = dispatcher;

        try {
          latest = { value: fn() };
        } finally {
          current = outer;
          internals.H = outerDispatcher;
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
    unmount: () => {
      me.phase = "unmounted";

      for (const run of me.cleanups.splice(0)) run();
    },
    settle: async () => {
      for (let i = 0; i < 10; i += 1) await new Promise((done) => setTimeout(done, 0));
    },
  };
};
