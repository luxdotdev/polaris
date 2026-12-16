# Tear Effect scheduler shim (`@polaris/protocol/tear-effect`)

`@anomaly/tear@0.3.0`'s `@anomaly/tear/host/effect` statically imports `effect/crypto/SecureRandom` and `effect/crypto/WebCrypto`, which were added in Effect 4.1. Because Polaris pins `effect@4.0.0-rc.118`, importing `@anomaly/tear/host/effect` fails at module load.

`EffectStepScheduler` bridges Tear's `StepScheduler` (`@anomaly/tear/host/schedule`) onto Effect 4's `Scheduler.Scheduler` and a virtual `Clock.Clock` so local `host()` Tear tests (`*.tear.ts`) can explore fiber interleavings with `--schedule random|pct`, `concurrency` rounds, and `--twice` deterministic replays.

## Usage

```ts
import { host, test } from "@anomaly/tear/mbt";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";

const myHost = host({
  open: () => new MyApp(), // owns `readonly sched = new EffectStepScheduler()`
  act(app, action) {
    const reply = app.dispatch(action);
    app.sched.pump();
    return reply;
  },
  round(app, actions) {
    const replies = actions.map((a) => app.dispatch(a));
    app.sched.pump();
    return replies;
  },
  scheduler: (app) => app.sched,
  observe: (app) => app.observe(),
  close: (app) => app.close(),
});
```

- Use `app.sched.fork(effect, "label")` so Tear records decisions against stable fiber labels.
- Async hosts call `await app.sched.run(effect)` in `act`: in a concurrent round the batch starts once every call of the round has arrived (`calls` in the step's schedule). Use `runNow` for work outside a step's batch: `open`, `close`, and a `round` hook that runs the whole round as one effect. `observe` may call `run`: Tear's `beginObserve`/`endObserve` make it run alone, in default order, without taking a decision from the schedule.
- `new EffectStepScheduler({ epochMs })` sets the virtual wall clock's start; `nowMs()` reads it and `advanceMs(ms)` moves it, waking due `Effect.sleep`s. `layer` provides the scheduler and clock to an app's Layers.
- Stuck work is decided by scheduler progress, never by wall-clock time: `run` rejects every call of its batch with `SchedulerStalled` once no fiber is runnable after the microtasks and one macrotask have run, and `settle` reports `quanta` when fibers never go quiet. Every `settle` result carries `nextTimerNs`, the earliest pending virtual `Effect.sleep` on the monotonic clock, so idle with timers pending is distinguishable from truly idle. Outside work the scheduler can't see (a real `mkdtemp`) is declared with `settle(waitFor)`, which waits for it up to `ioDeadlineMs` (default 10 s) and otherwise reports `io`, not settled.
- Use `app.sched.pumpWithSleeps()` when the code under test uses `Effect.sleep` (backoff/reopen timers). Both `pump` and `pumpWithSleeps` throw `SchedulerStalled` when fibers are still runnable after their quanta budget; `pumpWithSleeps` returns the next timer still pending, or null.
- For code that reads `Date.now()` / `setTimeout` directly (such as `wire.ts`), use `host({ clock: "virtual", ... })` instead; Tear forbids combining `clock: "virtual"` with a runtime `scheduler`.
- Run `bunx tear test src/tear/effectScheduler.tear.ts --plant-bug --schedule random --runs 50` from `packages/protocol` to verify fiber-race detection and `--twice` replay.
