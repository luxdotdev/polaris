/**
 * The phone's clock: real time plus what was skipped. `suspend` freezes JavaScript for a while as
 * iOS does (React Native's timers have wall-clock targets, `RCTTiming.mm`, so those due meanwhile
 * all fire on waking), and `skipTo` passes a wait nothing can interrupt without sitting through it.
 */
const real = {
  dateNow: Date.now.bind(Date),
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
};

/** Real time and timers, for what isn't the phone: the network path and this script's own polls. */
export const world = {
  now: () => performance.now(),
  after: (run: () => void, ms: number) => void real.setTimeout(run, ms),
  sleep: (ms: number) => new Promise<void>((resolve) => real.setTimeout(resolve, ms)),
};

/** What a timer call returns: enough of Node's Timeout for the code under test. */
class PhoneTimer {
  handle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly run: () => void,
    public due: number,
    readonly every: number | null
  ) {}

  ref() {
    this.handle?.ref();

    return this;
  }

  unref() {
    this.handle?.unref();

    return this;
  }
}

export interface PhoneClock {
  /** Milliseconds on the phone, skipped time included. */
  readonly now: () => number;
  /** Real time of the last timer that fired: work may still follow from it. */
  readonly lastFired: () => number;
  /** When the next timer is due; null with none set. */
  readonly nextDue: () => number | null;
  /** Moves the clock on by `ms`; timers due by then fire at once, in the order they were due. */
  readonly suspend: (ms: number) => void;
  /** Puts the real clock back. */
  readonly uninstall: () => void;
}

const clamp = (ms: number | undefined) => Math.max(0, ms ?? 0);

/** Replaces the global timers and `Date.now`, which the connection code and Effect both use. */
export const installPhoneClock = (): PhoneClock => {
  const timers = new Set<PhoneTimer>();
  let skipped = 0;
  let fired = 0;

  const now = () => world.now() + skipped;

  const arm = (timer: PhoneTimer) => {
    timer.handle = real.setTimeout(
      () => {
        fired = world.now();

        if (timer.every === null) timers.delete(timer);
        else {
          timer.due = now() + timer.every;
          arm(timer);
        }

        timer.run();
      },
      clamp(timer.due - now())
    );
  };

  const start = (run: () => void, ms: number | undefined, repeats: boolean) => {
    const timer = new PhoneTimer(run, now() + clamp(ms), repeats ? Math.max(1, clamp(ms)) : null);

    timers.add(timer);
    arm(timer);

    return timer;
  };

  const clear = (timer: PhoneTimer | ReturnType<typeof setTimeout> | null | undefined) => {
    if (!(timer instanceof PhoneTimer)) return;
    timers.delete(timer);

    if (timer.handle !== null) real.clearTimeout(timer.handle);
  };

  Object.assign(globalThis, {
    setTimeout: (run: (...args: Array<unknown>) => void, ms?: number, ...args: Array<unknown>) =>
      start(() => run(...args), ms, false),
    setInterval: (run: (...args: Array<unknown>) => void, ms?: number, ...args: Array<unknown>) =>
      start(() => run(...args), ms, true),
    clearTimeout: clear,
    clearInterval: clear,
  });
  Date.now = () => Math.floor(real.dateNow() + skipped);

  return {
    now,
    lastFired: () => fired,
    nextDue: () => {
      let next: number | null = null;

      for (const { due } of timers) next = next === null ? due : Math.min(next, due);

      return next;
    },
    suspend: (ms) => {
      skipped += ms;

      for (const timer of [...timers].sort((a, b) => a.due - b.due)) {
        if (timer.handle !== null) real.clearTimeout(timer.handle);
        arm(timer);
      }
    },
    uninstall: () => {
      for (const timer of timers) clear(timer);
      Object.assign(globalThis, {
        setTimeout: real.setTimeout,
        setInterval: real.setInterval,
        clearTimeout: real.clearTimeout,
        clearInterval: real.clearInterval,
      });
      Date.now = real.dateNow;
    },
  };
};
