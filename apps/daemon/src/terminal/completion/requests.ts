import { TerminalCompletionError, type TerminalId } from "@polaris/protocol";
import { abortError, interrupted, notRetired } from "./errors.ts";

const PER_TERMINAL = 2;

const PER_HOST = 16;

export type Retirement<A> =
  | { readonly retired: true; readonly result: A }
  | { readonly retired: false; readonly whenRetired?: Promise<boolean> };

interface Work<A> {
  readonly signal: AbortSignal;
  readonly run: (signal: AbortSignal) => Promise<Retirement<A>>;
  readonly finish: (result: A | TerminalCompletionError) => void;
}

/** A key occupies one slot until its process retires, with only the latest replacement waiting. */
class Slot<A> {
  private active: AbortController | undefined;
  private pending: Work<A> | undefined;
  private unconfirmed = false;

  submit(run: Work<A>["run"], signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve(abortError(signal));

    if (this.unconfirmed) return Promise.resolve(notRetired());
    this.active?.abort();
    this.pending?.finish(interrupted());
    const answer = Promise.withResolvers<A | TerminalCompletionError>();

    const cancelPending = () => {
      if (this.pending !== work) return;
      this.pending = undefined;
      work.finish(abortError(signal));
    };

    const work: Work<A> = {
      run,
      signal,
      finish: (result) => {
        signal.removeEventListener("abort", cancelPending);
        answer.resolve(result);
      },
    };

    this.pending = work;
    signal.addEventListener("abort", cancelPending, { once: true });

    return answer.promise;
  }

  private quarantine(
    work: Work<A>,
    whenRetired: Promise<boolean> | undefined,
    retired: () => void
  ) {
    this.unconfirmed = true;
    const error = notRetired();
    work.finish(error);
    this.pending?.finish(error);
    this.pending = undefined;

    const onRetirement = (confirmed: boolean) => {
      if (confirmed) retired();
    };

    void whenRetired?.then(onRetirement);
  }

  async drain(retired: () => void) {
    while (this.pending !== undefined) {
      const work = this.pending;
      this.pending = undefined;
      const active = new AbortController();
      this.active = active;
      const signal = AbortSignal.any([work.signal, active.signal]);
      const notRetiredOutcome = (): Retirement<A> => ({ retired: false });
      const outcome = await work.run(signal).catch(notRetiredOutcome);
      this.active = undefined;

      if (!outcome.retired) {
        this.quarantine(work, outcome.whenRetired, retired);

        return;
      }

      work.finish(signal.aborted ? abortError(signal) : outcome.result);
    }

    retired();
  }
}

export class GeneratorRequests<A> {
  private readonly terminals = new Map<TerminalId, Map<string, Slot<A>>>();
  private hostSlots = 0;

  run(id: TerminalId, key: string, run: Work<A>["run"], signal: AbortSignal, ended: AbortSignal) {
    if (signal.aborted || ended.aborted)
      return Promise.resolve(abortError(signal.aborted ? signal : ended));

    const slots = this.terminals.get(id) ?? new Map<string, Slot<A>>();
    const existing = slots.get(key);

    if (existing !== undefined) return existing.submit(run, signal);

    if (this.hostSlots >= PER_HOST || slots.size >= PER_TERMINAL)
      return Promise.resolve(
        new TerminalCompletionError({ message: "Too many generators are running" })
      );

    const slot = new Slot<A>();
    const result = slot.submit(run, signal);
    slots.set(key, slot);
    this.terminals.set(id, slots);
    this.hostSlots++;

    // Terminal end detaches the key, but only confirmed retirement frees Host capacity.
    const detach = () => {
      const current = this.terminals.get(id);

      if (current?.get(key) !== slot) return;

      current.delete(key);

      if (current.size === 0) this.terminals.delete(id);
    };

    ended.addEventListener("abort", detach, { once: true });
    void slot.drain(() => {
      ended.removeEventListener("abort", detach);
      detach();
      this.hostSlots--;
    });

    return result;
  }
}
