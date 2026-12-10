import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Semaphore } from "effect";
import { EffectStepScheduler } from "./effectScheduler.testing.ts";

const BUG = "lost-increment-race";

type CounterAction = { readonly op: "inc"; readonly worker: string };

interface ActReply {
  readonly ok: boolean;
}

interface CounterSnap {
  readonly value: number;
}

class CounterApp {
  readonly sched = new EffectStepScheduler({ maxOpsBeforeYield: 3 });
  private readonly lock = Semaphore.makeUnsafe(1);
  private readonly box = { value: 0 };

  constructor(private readonly buggy: boolean) {}

  dispatch(action: CounterAction): ActReply {
    const box = this.box;

    // Unsynchronized read-yield-write loses updates when two fibers interleave under --schedule random.
    const step = Effect.gen(function* () {
      const current = box.value;
      yield* Effect.yieldNow;
      box.value = current + 1;
    });

    const guarded = this.buggy ? step : this.lock.withPermit(step);
    this.sched.fork(guarded, `inc:${action.worker}`);

    return { ok: true };
  }

  observe(): CounterSnap {
    return { value: this.box.value };
  }

  close(): void {
    this.sched.teardown();
  }
}

const counterHost = host<CounterApp, CounterAction, ActReply, CounterSnap>({
  open: (ctx) => new CounterApp(ctx.bug === BUG),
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

interface ModelState {
  expected: number;
}

export default test<CounterAction, ModelState, { counter: typeof counterHost }>({
  id: "effect-step-scheduler",
  bug: BUG,
  maxSteps: 6,
  concurrency: 2,
  hosts: { counter: counterHost },
  state: () => ({ expected: 0 }),
  choices(): Choice<CounterAction>[] {
    return [
      choice<CounterAction>({ op: "inc", worker: "a" }),
      choice<CounterAction>({ op: "inc", worker: "b" }),
    ];
  },
  act(w, action) {
    w.state.expected += 1;
    w.hosts.counter.send(action);
  },
  check(w) {
    expect(w.snapshots.counter.value, "no-lost-increments").toEqual(w.state.expected);
  },
});
