import { TerminalCompletionError, type TerminalId } from "@polaris/protocol";
import { interrupted } from "./command.ts";

const PER_TERMINAL = 2;

const PER_HOST = 16;

export const failed = () => new TerminalCompletionError({ message: "Generator could not be run" });

interface Work<A> {
  readonly signal: AbortSignal;
  readonly run: (signal: AbortSignal) => Promise<A>;
  readonly finish: (result: A | TerminalCompletionError) => void;
}

/** A key occupies one slot until its process retires, with only the latest replacement waiting. */
class Slot<A> {
  private active: AbortController | undefined;
  private pending: Work<A> | undefined;

  submit(run: Work<A>["run"], signal: AbortSignal) {
    this.cancel();
    const answer = Promise.withResolvers<A | TerminalCompletionError>();
    this.pending = { run, signal, finish: answer.resolve };

    return answer.promise;
  }

  cancel() {
    this.active?.abort();
    this.pending?.finish(interrupted());
    this.pending = undefined;
  }

  async drain(retired: () => void) {
    while (this.pending !== undefined) {
      const work = this.pending;
      this.pending = undefined;
      this.active = new AbortController();
      const signal = AbortSignal.any([work.signal, this.active.signal]);
      const result = signal.aborted ? interrupted() : await work.run(signal).catch(failed);
      this.active = undefined;
      work.finish(signal.aborted ? interrupted() : result);
    }

    retired();
  }
}

export class GeneratorRequests<A> {
  private readonly terminals = new Map<TerminalId, Map<string, Slot<A>>>();
  private size = 0;

  run(id: TerminalId, key: string, run: Work<A>["run"], signal: AbortSignal) {
    const slots = this.terminals.get(id) ?? new Map<string, Slot<A>>();
    const existing = slots.get(key);

    if (existing !== undefined) return existing.submit(run, signal);

    if (this.size >= PER_HOST || slots.size >= PER_TERMINAL)
      return Promise.resolve(
        new TerminalCompletionError({ message: "Too many generators are running" })
      );

    const slot = new Slot<A>();
    const result = slot.submit(run, signal);
    slots.set(key, slot);
    this.terminals.set(id, slots);
    this.size++;
    void slot.drain(() => {
      slots.delete(key);
      this.size--;

      if (slots.size === 0) this.terminals.delete(id);
    });

    return result;
  }

  close(id: TerminalId) {
    for (const slot of this.terminals.get(id)?.values() ?? []) slot.cancel();
  }
}
