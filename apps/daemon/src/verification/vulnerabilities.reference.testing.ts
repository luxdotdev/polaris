/**
 * `packages/spec/vulnerabilities.qnt`'s `apply`, transcribed for the model-based test. It keeps the
 * spec's names and reads nothing of the decider, so the two can disagree. Differences:
 * - no MAX_SWEEPS or MAX_FIXES, which only bound the simulation;
 * - a merge into a record already merged away takes its survivor, which two records can't show;
 * - a Lead's seat is given: seats, hand-over and other Loops are the commit's, not the decider's.
 */

/** Harness -1 is a scanner; Model 0 is unknown. */
export interface Runner {
  readonly harness: number;
  readonly model: number;
}

export interface Fix {
  readonly runner: Runner;
  readonly afterSweep: number;
}

export type Status = "none" | "open" | "fixed" | "dismissed";

export interface Rec {
  readonly status: Status;
  readonly credits: ReadonlyMap<number, number>;
  readonly firstSweeps: ReadonlySet<number>;
  readonly fixes: ReadonlyArray<Fix>;
  readonly fixedBy: number;
  readonly mergedInto: number;
  readonly reopenedByUser: boolean;
  readonly leadDismissed: boolean;
}

export interface RefSweep {
  readonly id: number;
  readonly runner: Runner;
  readonly ended: boolean;
  readonly found: ReadonlySet<number>;
  readonly noLongerFound: ReadonlySet<number>;
}

const blank: Rec = {
  status: "none",
  credits: new Map(),
  firstSweeps: new Set(),
  fixes: [],
  fixedBy: 0,
  mergedInto: 0,
  reopenedByUser: false,
  leadDismissed: false,
};

const union = <A>(a: ReadonlySet<A>, b: ReadonlySet<A>): ReadonlySet<A> => new Set([...a, ...b]);

const same = (a: Runner, b: Runner) => a.harness === b.harness && a.model === b.model;

const independent = (a: Runner, b: Runner) =>
  a.harness !== b.harness || (a.model > 0 && b.model > 0 && a.model !== b.model);

const isOpus = (r: Runner) => r.harness === 0 && r.model === 1;

const isHelper = (r: Runner) => r.harness === 1 && r.model === 3;

/** The spec's helper is a Subagent of the opus runner's session. */
const sameChain = (a: Runner, b: Runner) =>
  same(a, b) || (isOpus(a) && isHelper(b)) || (isHelper(a) && isOpus(b));

const lastFound = (r: Rec) => Math.max(0, ...r.credits.keys());

export const severity = (r: Rec) => Math.max(0, ...r.credits.values());

const standing = (r: Rec) => r.fixes.filter((f) => f.afterSweep >= lastFound(r));

const verdict = (r: Rec, s: RefSweep) => {
  const fixes = standing(r);

  if (s.runner.harness < 0) return "imported";

  if (fixes.length === 0) return "no-fix";

  if (fixes.some((f) => f.afterSweep >= s.id)) return "not-later";

  if (fixes.some((f) => same(f.runner, s.runner) && f.runner.model > 0))
    return "same-harness-and-model";

  if (!fixes.every((f) => independent(f.runner, s.runner))) return "unknown-model";

  return fixes.some((f) => sameChain(f.runner, s.runner)) ? "same-chain" : "verified";
};

const credit = (credits: ReadonlyMap<number, number>, sweep: number, given: number) =>
  new Map(credits).set(sweep, Math.max(credits.get(sweep) ?? 0, given));

const joined = (dup: ReadonlyMap<number, number>, into: ReadonlyMap<number, number>) =>
  [...into].reduce<ReadonlyMap<number, number>>(
    (held, [sweep, given]) => credit(held, sweep, given),
    dup
  );

const mergeable = (byUser: boolean, f: Rec, t: Rec) => {
  if (!byUser && (f.leadDismissed || t.leadDismissed)) return false;

  if (f.status === t.status) return true;

  if (f.status === "dismissed" || t.status === "dismissed")
    return byUser && f.status !== "fixed" && t.status !== "fixed";
  const [open, fixed] = f.status === "open" ? [f, t] : [t, f];

  return lastFound(open) > fixed.fixedBy;
};

const mergedStatus = (f: Rec, t: Rec): Status =>
  f.status === "open" || t.status === "open" ? "open" : t.status;

/** Each rule answers whether it was accepted; a refusal changes nothing. */
export class VulnerabilitiesReference {
  readonly records: Map<number, Rec>;
  readonly sweeps: Array<RefSweep> = [];
  /** What the run reached, as the spec's witnesses. */
  readonly reached = new Set<string>();

  constructor(ids: ReadonlyArray<number>) {
    this.records = new Map(ids.map((id) => [id, blank]));
  }

  get(id: number): Rec {
    return this.records.get(id) ?? blank;
  }

  named(id: number): number {
    const { mergedInto } = this.get(id);

    return mergedInto > 0 ? this.named(mergedInto) : id;
  }

  running(runner: Runner) {
    return this.sweeps.find((s) => same(s.runner, runner) && !s.ended);
  }

  start(runner: Runner): boolean {
    if (this.running(runner) !== undefined) return false;
    this.sweeps.push({
      id: this.sweeps.length + 1,
      runner,
      ended: false,
      found: new Set(),
      noLongerFound: new Set(),
    });

    return true;
  }

  find(runner: Runner, record: number, given: number): boolean {
    const s = this.running(runner);

    if (s === undefined) return false;
    const id = this.named(record);
    const r = this.get(id);

    this.put(id, {
      credits: credit(r.credits, s.id, given),
      firstSweeps: r.status === "none" ? new Set([s.id]) : r.firstSweeps,
    });
    this.sweep(s, { found: union(s.found, new Set([id])) });

    if (r.status === "none") this.move(id, "open");
    else if (r.status === "fixed" && s.id > r.fixedBy) {
      this.move(id, "open");
      this.reached.add(runner.harness < 0 ? "import reopened" : "found again");
    } else if (r.status === "fixed") this.reached.add("late find");
    else if (r.status === "dismissed") this.reached.add("dismissed found");

    return true;
  }

  recordFix(runner: Runner, record: number): boolean {
    const id = this.named(record);
    const r = this.get(id);

    if (r.status !== "open") return false;
    this.put(id, { fixes: [...r.fixes, { runner, afterSweep: this.sweeps.length }] });

    return true;
  }

  /** `gone` is the record no longer found, or 0. */
  finish(runner: Runner, gone: number): boolean {
    const s = this.running(runner);

    if (s === undefined) return false;
    const id = this.named(gone);
    const r = this.get(id);

    if (s.found.has(id)) return false;
    const observed = r.status === "open" || r.status === "fixed" ? [id] : [];

    this.sweep(s, { ended: true, noLongerFound: new Set(observed) });

    if (r.status !== "open") return true;
    const answer = verdict(r, s);

    this.reached.add(answer);

    if (answer === "verified") this.move(id, "fixed", s.id);

    return true;
  }

  dismiss(byUser: boolean, record: number): boolean {
    const id = this.named(record);

    if (!byUser || this.get(id).status !== "open") return false;
    this.move(id, "dismissed");

    return true;
  }

  /** `sweeps` are the seat's: its Constellation's, without any Lead's own. */
  leadDismiss(sweeps: ReadonlySet<number>, record: number): boolean {
    const id = this.named(record);
    const r = this.get(id);
    const scoped = r.firstSweeps.size > 0 && [...r.firstSweeps].every((s) => sweeps.has(s));

    if (!scoped || r.status !== "open") return false;

    if (r.reopenedByUser) {
      this.reached.add("Lead refused after a reopen");

      return false;
    }

    this.move(id, "dismissed");
    this.put(id, { leadDismissed: true });
    this.reached.add("Lead dismissed");

    return true;
  }

  reopen(byUser: boolean, record: number): boolean {
    const id = this.named(record);

    if (!byUser || this.get(id).status !== "dismissed") return false;
    this.move(id, "open");
    this.put(id, { reopenedByUser: true });
    this.reached.add("reopened");

    return true;
  }

  merge(byUser: boolean, dup: number, target: number): boolean {
    const into = this.named(target);
    const [f, t] = [this.get(dup), this.get(into)];

    if (dup === into || f.mergedInto > 0 || f.status === "none" || t.status === "none")
      return false;

    if (!mergeable(byUser, f, t)) return false;
    const now = mergedStatus(f, t);
    const dismissed = f.status === "dismissed" || t.status === "dismissed";

    if (now === "fixed" && f.fixedBy > t.fixedBy)
      this.reached.add("merged Fixed into one fixed earlier");

    this.put(into, {
      status: now,
      credits: joined(f.credits, t.credits),
      firstSweeps: union(f.firstSweeps, t.firstSweeps),
      fixes: [...f.fixes, ...t.fixes],
      fixedBy: now === "fixed" ? Math.max(f.fixedBy, t.fixedBy) : 0,
      reopenedByUser: f.reopenedByUser || t.reopenedByUser || (now === "open" && dismissed),
      leadDismissed: now === "dismissed" && t.leadDismissed,
    });
    this.put(dup, { mergedInto: into });
    this.renameFound(dup, into);
    this.reached.add(f.status === t.status ? "merged" : `merged ${f.status} into ${t.status}`);

    return true;
  }

  /** The spec's `merge` for `found` and its `normalizedMissing` for `noLongerFound`. */
  private renameFound(dup: number, into: number) {
    const renamed = (ids: ReadonlySet<number>) =>
      new Set([...ids].map((id) => (id === dup ? into : id)));

    for (const s of this.sweeps) {
      const found = renamed(s.found);

      const missing = [...renamed(s.noLongerFound)].filter((id) => !found.has(id));

      this.sweep(s, { found, noLongerFound: new Set(missing) });
    }
  }

  private put(id: number, patch: Partial<Rec>) {
    this.records.set(id, { ...this.get(id), ...patch });
  }

  private sweep(s: RefSweep, patch: Partial<RefSweep>) {
    this.sweeps[s.id - 1] = { ...s, ...patch };
  }

  private move(id: number, status: Status, fixedBy = 0) {
    this.put(id, { status, fixedBy, leadDismissed: false });
  }
}
