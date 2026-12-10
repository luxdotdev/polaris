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
- Use `app.sched.pumpWithSleeps()` when the code under test uses `Effect.sleep` (backoff/reopen timers).
- For code that reads `Date.now()` / `setTimeout` directly (such as `wire.ts`), use `host({ clock: "virtual", ... })` instead; Tear forbids combining `clock: "virtual"` with a runtime `scheduler`.
- Run `bunx tear test src/tear/effectScheduler.tear.ts --plant-bug --schedule random --runs 50` from `packages/protocol` to verify fiber-race detection and `--twice` replay.
