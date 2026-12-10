import { assert, choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { Cause, Effect, Exit, Fiber, Scope, Stream } from "effect";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- *.tear.ts test file driving scoped factory (no Layer exists)
import { type ByteStreamEndpoint, makeByteStreamEndpoint } from "./byteStreamFlow.ts";
import { EffectStepScheduler } from "./tear/effectScheduler.testing.ts";
import type { TransportError } from "./wire.ts";

const PEER_WINDOW = 8;

type FlowAction =
  | { readonly op: "write"; readonly len: number }
  | { readonly op: "credit"; readonly bytes: number }
  | { readonly op: "interrupt"; readonly id: number };

interface ActReply {
  readonly ok: boolean;
}

interface WriterSnap {
  readonly id: number;
  readonly len: number;
  readonly status: "running" | "done" | "interrupted" | "failed";
}

interface FlowSnap {
  readonly bytesQueued: number;
  readonly bytesCredited: number;
  readonly creditRejected: boolean;
  readonly received: ReadonlyArray<number>;
  readonly writers: ReadonlyArray<WriterSnap>;
}

interface WriterEntry {
  readonly id: number;
  readonly len: number;
  readonly fiber: Fiber.Fiber<void, never>;
  status: "running" | "done" | "interrupted" | "failed";
}

class FlowApp {
  readonly sched = new EffectStepScheduler({ maxOpsBeforeYield: 3 });
  readonly scope: Scope.Closeable;
  readonly endpoint: ByteStreamEndpoint;
  readonly received: Array<number> = [];
  readonly writers = new Map<number, WriterEntry>();
  bytesQueued = 0;
  bytesCredited = 0;
  creditRejected = false;
  nextWriterId = 1;

  constructor() {
    this.scope = Scope.makeUnsafe();

    const epFiber = this.sched.fork(
      makeByteStreamEndpoint<TransportError>({
        incoming: () => Stream.never,
        window: PEER_WINDOW,
        peerWindow: PEER_WINDOW,
        grant: () => Effect.void,
      }).pipe(Effect.provideService(Scope.Scope, this.scope)),
      "setup"
    );

    this.sched.pump();
    const exit = epFiber.pollUnsafe();

    if (exit === undefined || Exit.isFailure(exit))
      throw new Error("failed to build byte stream endpoint");
    this.endpoint = exit.value;

    this.sched.fork(
      this.endpoint.outgoing.pipe(
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            this.bytesQueued += chunk.byteLength;

            for (const byte of chunk) this.received.push(byte);
          })
        ),
        Effect.ignore
      ),
      "drain"
    );
    this.sched.pump();
  }

  dispatch(action: FlowAction): ActReply {
    switch (action.op) {
      case "write": {
        const id = this.nextWriterId++;
        const payload = Uint8Array.from({ length: action.len }, (_, i) => id * 16 + i);
        let entry: WriterEntry | null = null;

        const fiber = this.sched.fork(
          this.endpoint.transport.write(payload).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (entry === null) return;

                if (Exit.isSuccess(exit)) entry.status = "done";
                else if (Cause.hasInterrupts(exit.cause)) entry.status = "interrupted";
                else entry.status = "failed";
              })
            ),
            Effect.ignore
          ),
          `write:${id}`
        );

        entry = { id, len: action.len, fiber, status: "running" };
        this.writers.set(id, entry);

        return { ok: true };
      }

      case "credit": {
        this.sched.fork(
          Effect.sync(() => {
            const uncredited = this.bytesQueued - this.bytesCredited;
            const amount = Math.min(action.bytes, uncredited);

            if (amount < 1) return;

            if (this.endpoint.credited(amount)) this.bytesCredited += amount;
            else this.creditRejected = true;
          }),
          `credit:${action.bytes}`
        );

        return { ok: true };
      }

      case "interrupt": {
        const entry = this.writers.get(action.id);

        if (entry === undefined) return { ok: false };
        this.sched.fork(Fiber.interrupt(entry.fiber), `interrupt:${action.id}`);

        return { ok: true };
      }
    }
  }

  observe(): FlowSnap {
    return {
      bytesQueued: this.bytesQueued,
      bytesCredited: this.bytesCredited,
      creditRejected: this.creditRejected,
      received: [...this.received],
      writers: [...this.writers.values()].map((w) => ({
        id: w.id,
        len: w.len,
        status: w.status,
      })),
    };
  }

  close(): void {
    this.sched.fork(Scope.close(this.scope, Exit.void), "close");
    this.sched.pump();
    this.sched.teardown();
  }
}

const flowHost = host<FlowApp, FlowAction, ActReply, FlowSnap>({
  open: () => new FlowApp(),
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
  nextId: number;
}

export default test<FlowAction, ModelState, { flow: typeof flowHost }>({
  id: "byte-stream-flow",
  maxSteps: 14,
  concurrency: 2,
  hosts: { flow: flowHost },
  state: () => ({ nextId: 1 }),
  choices(w): Choice<FlowAction>[] {
    const snap = w.snapshots.flow;
    const out: Choice<FlowAction>[] = [];
    const uncredited = snap.bytesQueued - snap.bytesCredited;

    if (snap.writers.length < 12) {
      out.push(choice<FlowAction>({ op: "write", len: 3 }, 2));
      out.push(choice<FlowAction>({ op: "write", len: 8 }, 2));
      out.push(choice<FlowAction>({ op: "write", len: 10 }, 1));
    }

    if (uncredited > 0) {
      out.push(choice<FlowAction>({ op: "credit", bytes: uncredited }, 3));

      if (uncredited > 1)
        out.push(choice<FlowAction>({ op: "credit", bytes: Math.ceil(uncredited / 2) }, 2));
    }

    for (const writer of snap.writers) {
      if (writer.status === "running") {
        out.push(choice<FlowAction>({ op: "interrupt", id: writer.id }, 2));
      }
    }

    return out;
  },
  act(w, action) {
    w.hosts.flow.send(action);
  },
  check(w) {
    const snap = w.snapshots.flow;
    const uncredited = snap.bytesQueued - snap.bytesCredited;
    const running = snap.writers.filter((wr) => wr.status === "running");

    expect(snap.creditRejected, "valid-credit-accepted").toEqual(false);
    assert(uncredited >= 0, "uncredited-non-negative", `uncredited=${uncredited}`);
    assert(
      uncredited <= PEER_WINDOW,
      "uncredited-within-window",
      `uncredited=${uncredited} > window=${PEER_WINDOW}`
    );

    // At quiet, a blocked writer implies zero credit available, so uncredited must fill the window.
    if (running.length > 0) {
      if (uncredited < PEER_WINDOW && snap.writers.some((wr) => wr.status === "interrupted")) {
        knownBug("credit-reserved-lost-on-interrupt", { issue: "ENG-1441" });
      }

      expect(uncredited, "outstanding-matches-queued-minus-credited").toEqual(PEER_WINDOW);
    }

    const perWriter = new Map<number, Array<number>>();

    for (const byte of snap.received) {
      const id = Math.floor(byte / 16);
      const offset = byte % 16;
      const list = perWriter.get(id) ?? [];
      list.push(offset);
      perWriter.set(id, list);
    }

    for (const writer of snap.writers) {
      const offsets = perWriter.get(writer.id) ?? [];

      for (let i = 0; i < offsets.length; i++) {
        expect(offsets[i], "write-bytes-in-order").toEqual(i);
      }

      if (writer.status === "done") {
        expect(offsets.length, "completed-write-delivered-all-bytes").toEqual(writer.len);
      }
    }
  },
});
