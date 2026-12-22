import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Pacer } from "./pacer.ts";

/** Independent oracle mirroring apps/relay/src/limits.rs TokenBucket and session.rs 2x burst. */
class RelayTokenBucket {
  private tokens: number;
  private lastMs: number;

  constructor(
    private readonly perSecond: number,
    private readonly burst: number,
    nowMs: number
  ) {
    this.tokens = burst;
    this.lastMs = nowMs;
  }

  take(count: number, nowMs: number): boolean {
    const refill = ((nowMs - this.lastMs) / 1000) * this.perSecond;
    this.tokens = Math.min(this.burst, this.tokens + refill);
    this.lastMs = nowMs;

    if (this.tokens < count) return false;
    this.tokens -= count;

    return true;
  }
}

interface FakeTimer {
  readonly id: number;
  readonly due: number;
  readonly fn: () => void;
}

const restoreProperty = (
  target: typeof Date | typeof globalThis,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined
) => {
  if (descriptor !== undefined) Reflect.defineProperty(target, key, descriptor);
};

const withFakeClock = async <A>(run: (advance: (ms: number) => void) => Promise<A>): Promise<A> => {
  const realNow = Reflect.getOwnPropertyDescriptor(Date, "now");
  const realSetTimeout = Reflect.getOwnPropertyDescriptor(globalThis, "setTimeout");
  const realClearTimeout = Reflect.getOwnPropertyDescriptor(globalThis, "clearTimeout");
  let now = 1_700_000_000_000;
  let nextId = 1;
  const timers: Array<FakeTimer> = [];

  Date.now = () => now;

  Object.defineProperty(globalThis, "setTimeout", {
    value: (fn: () => void, ms = 0) => {
      const id = nextId++;
      timers.push({ id, due: now + Math.max(0, ms), fn });

      return id;
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, "clearTimeout", {
    value: (id: number) => {
      const idx = timers.findIndex((t) => t.id === id);

      if (idx >= 0) timers.splice(idx, 1);
    },
    configurable: true,
    writable: true,
  });

  const advance = (ms: number) => {
    now += Math.max(0, ms);
  };

  let settled = false;
  let result: A | undefined;
  let failure: unknown;
  let failed = false;

  try {
    const work = run(advance).then(
      (value) => {
        settled = true;
        result = value;
      },
      (error) => {
        settled = true;
        failed = true;
        failure = error;
      }
    );

    let ticks = 0;

    while (!settled) {
      for (let i = 0; i < 32 && !settled && timers.length === 0; i++) await Promise.resolve();

      if (settled) break;

      if (timers.length === 0)
        throw new Error("fake-clock-stalled: pending promise with no timers");

      if (++ticks > 2_000) throw new Error("pacer-livelock: exceeded 2000 virtual sleep ticks");
      timers.sort((a, b) => a.due - b.due || a.id - b.id);
      const next = timers.shift()!;

      if (next.due > now) now = next.due;
      next.fn();
    }

    await work;

    if (failed) throw failure;

    // SAFETY: work resolved without failure, so result was assigned.
    return result as A;
  } finally {
    restoreProperty(Date, "now", realNow);
    restoreProperty(globalThis, "setTimeout", realSetTimeout);
    restoreProperty(globalThis, "clearTimeout", realClearTimeout);
  }
};

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x0ace_0001n };

const limitsGen = gen.record({
  messagesPerSecond: gen.int({ min: 1, max: 20 }),
  bytesPerSecond: gen.int({ min: 100, max: 2_000 }),
});

const stepGen = gen.record({
  gapMs: gen.constantFrom(0, 0, 5, 50, 500, 2_500),
  /** Fraction of bytesPerSecond (0..200% covers 0, <=0.8 headroom, >byteRate, up to 2x burst). */
  sizesPct: gen.array(gen.int({ min: 0, max: 200 }), { minLength: 1, maxLength: 6 }),
});

propTest(
  "paced traffic never triggers the relay 4429 token buckets and preserves FIFO order",
  prOptions,
  property(
    limitsGen,
    gen.array(stepGen, { minLength: 1, maxLength: 8 }),
    async (limits, batches) => {
      await withFakeClock(async (advance) => {
        const start = Date.now();

        const msgBucket = new RelayTokenBucket(
          limits.messagesPerSecond,
          limits.messagesPerSecond * 2,
          start
        );

        const byteBucket = new RelayTokenBucket(
          limits.bytesPerSecond,
          limits.bytesPerSecond * 2,
          start
        );

        const pacer = new Pacer(limits);

        const expectedOrder: Array<number> = [];
        const sentOrder: Array<number | undefined> = [];
        const idOf = new Map<Uint8Array, number>();
        let seq = 0;

        for (const batch of batches) {
          if (batch.gapMs > 0) advance(batch.gapMs);

          const payloads = batch.sizesPct.map((pct) => {
            const size = Math.floor((limits.bytesPerSecond * pct) / 100);
            const buf = new Uint8Array(size);
            const id = seq++;
            expectedOrder.push(id);
            idOf.set(buf, id);

            return buf;
          });

          await pacer.enqueue(payloads, (msg) => {
            const now = Date.now();
            sentOrder.push(idOf.get(msg));
            expect(
              msgBucket.take(1, now),
              `relay-4429-messages at t=${now - start}ms size=${msg.byteLength}`
            ).toBe(true);
            expect(
              byteBucket.take(msg.byteLength, now),
              `relay-4429-bytes at t=${now - start}ms size=${msg.byteLength}`
            ).toBe(true);
          });
        }

        expect(sentOrder, "fifo-order").toEqual(expectedOrder);
      });
    }
  )
);

propTest(
  "concurrent pacer.enqueue calls stay under relay 4429 limits and serialize in call order",
  prOptions,
  property(
    limitsGen,
    gen.array(gen.array(gen.int({ min: 0, max: 200 }), { minLength: 1, maxLength: 4 }), {
      minLength: 2,
      maxLength: 5,
    }),
    async (limits, concurrentBatches) => {
      await withFakeClock(async () => {
        const start = Date.now();

        const msgBucket = new RelayTokenBucket(
          limits.messagesPerSecond,
          limits.messagesPerSecond * 2,
          start
        );

        const byteBucket = new RelayTokenBucket(
          limits.bytesPerSecond,
          limits.bytesPerSecond * 2,
          start
        );

        const pacer = new Pacer(limits);

        const expectedOrder: Array<number> = [];
        const sentOrder: Array<number | undefined> = [];
        const idOf = new Map<Uint8Array, number>();
        let seq = 0;

        const promises = concurrentBatches.map((sizesPct) => {
          const payloads = sizesPct.map((pct) => {
            const size = Math.floor((limits.bytesPerSecond * pct) / 100);
            const buf = new Uint8Array(size);
            const id = seq++;
            expectedOrder.push(id);
            idOf.set(buf, id);

            return buf;
          });

          return pacer.enqueue(payloads, (msg) => {
            const now = Date.now();
            sentOrder.push(idOf.get(msg));
            expect(msgBucket.take(1, now), "concurrent-relay-4429-messages").toBe(true);
            expect(byteBucket.take(msg.byteLength, now), "concurrent-relay-4429-bytes").toBe(true);
          });
        });

        await Promise.all(promises);
        expect(sentOrder, "concurrent-fifo-order").toEqual(expectedOrder);
      });
    }
  )
);

test("pacer-livelock-at-1-msg-per-sec (ENG-1458)", async () => {
  await withFakeClock(async () => {
    const pacer = new Pacer({ messagesPerSecond: 1, bytesPerSecond: 1_000 });
    let sent = 0;

    await pacer.enqueue([new Uint8Array(10)], () => {
      sent++;
    });

    expect(sent, "sent-at-1-msg-per-sec").toBe(1);
  });
});
