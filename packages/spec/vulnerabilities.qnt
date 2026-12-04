// -*- mode: Bluespec; -*-
/**
 * Vulnerabilities (ENG-1085, ADR 0123): the status of one Vulnerability in a Workspace as
 * Sweeps find it, agents record fixes, and the user dismisses and reopens. It becomes Fixed
 * only when a Sweep that started after every standing fix, on another Harness or Model than
 * each of them, no longer finds it; only the user dismisses and reopens; a Dismissed one
 * stays Dismissed when found again; a Fixed one is Open again once a Sweep finds it. The
 * decider is `apps/daemon/src/vulnerabilities/decider.ts`, the rule `checkFix` in the
 * protocol's `vulnerabilities.ts`, the fold `apps/daemon/src/store/vulnerabilities.ts`;
 * README.md, "Vulnerabilities", maps the names.
 *
 * A runner is one Harness and Model as a small integer, with one Agent Session each. Sweeps
 * are numbered from 1 in the order they start, as `S-<n>` is.
 */
module vulnerabilities_model {
  /** A Sweep on the Harness and Model of a fix confirms that fix. */
  const BUG_SAME_RUNNER_CONFIRMS: bool
  /** A Sweep that no longer finds it makes it Fixed with no fix recorded. */
  const BUG_NO_FIX_NEEDED: bool
  /** An agent dismisses. */
  const BUG_AGENT_DISMISSES: bool
  /** A Sweep that finds a Dismissed one makes it Open. */
  const BUG_FIND_REOPENS_DISMISSED: bool

  pure val RUNNERS = Set(0, 1, 2)
  pure val MAX_SWEEPS = 5
  pure val MAX_FIXES = 3

  type Sweep = { id: int, runner: int, ended: bool, found: bool }
  /** `afterSweep` is the number of the newest Sweep when the fix was recorded. */
  type Fix = { runner: int, afterSweep: int }
  type Change = { was: str, now: str, by: str }
  type Outcome = Nothing | Done | Refused
  type View = {
    /** `none` (not recorded yet), `open`, `fixed` or `dismissed`. */
    status: str,
    sweeps: List[Sweep],
    /** The Sweeps that found it. */
    credits: Set[int],
    fixes: Set[Fix],
    /** The Sweep that made it Fixed; 0 unless Fixed. */
    fixedBy: int,
    last: Outcome,
    // Ghosts: every status change with who made it (`user`, `agent` or `sweep`), and for
    // each time it became Fixed, the Sweep and the fixes that stood then.
    changes: Set[Change],
    confirmed: Set[{ sweep: int, runner: int, fixes: Set[Fix] }],
  }

  type Event =
    /** `sweep_start` by a runner's session. */
    | Start(int)
    /** `vulnerability_record` in the runner's running Sweep: recorded, or found again. */
    | Find(int)
    /** `vulnerability_update { fix }` by a runner's session. */
    | RecordFix(int)
    /** `sweep_finish`, naming it in `noLongerFinds` or not. */
    | Finish({ runner: int, noLongerFinds: bool })
    /** `vulnerabilities.dismiss`, or an agent trying the same. */
    | Dismiss(str)
    | Reopen(str)

  pure val empty: View = {
    status: "none", sweeps: [], credits: Set(), fixes: Set(), fixedBy: 0, last: Nothing,
    changes: Set(), confirmed: Set(),
  }

  pure def running(v: View, runner: int): List[Sweep] =
    v.sweeps.select(s => s.runner == runner and not(s.ended))
  pure def lastFound(v: View): int = v.credits.fold(0, (highest, c) => if (c > highest) c else highest)
  /** `standingFixes`: the fixes recorded since a Sweep last found it. */
  pure def standing(v: View): Set[Fix] = v.fixes.filter(f => f.afterSweep >= lastFound(v))
  /** `checkFix` is `verified`. */
  pure def verified(v: View, s: Sweep): bool = and {
    BUG_NO_FIX_NEEDED or standing(v).size() > 0,
    standing(v).forall(f => f.afterSweep < s.id),
    BUG_SAME_RUNNER_CONFIRMS or standing(v).forall(f => f.runner != s.runner),
  }
  pure def refused(v: View): View = { ...v, last: Refused }
  pure def moved(v: View, now: str, by: str): View =
    { ...v, status: now, changes: v.changes.union(Set({ was: v.status, now: now, by: by })), last: Done }
  pure def withSweep(v: View, changed: Sweep): View =
    { ...v, sweeps: v.sweeps.foldl([], (acc, s) => acc.append(if (s.id == changed.id) changed else s)) }

  /** One running Sweep per session. */
  pure def start(v: View, runner: int): View =
    if (running(v, runner).length() > 0 or v.sweeps.length() >= MAX_SWEEPS) refused(v)
    else {
      ...v,
      sweeps: v.sweeps.append({ id: v.sweeps.length() + 1, runner: runner, ended: false, found: false }),
      last: Done,
    }

  /** The Sweep is credited whatever the status; only a Fixed one changes status. */
  pure def find(v: View, runner: int): View =
    if (running(v, runner).length() == 0) refused(v)
    else {
      val s = running(v, runner)[0]
      val credited = withSweep({ ...v, credits: v.credits.union(Set(s.id)), last: Done }, { ...s, found: true })
      if (v.status == "none") moved(credited, "open", "sweep")
      else if (v.status == "fixed") moved({ ...credited, fixedBy: 0 }, "open", "sweep")
      else if (v.status == "dismissed" and BUG_FIND_REOPENS_DISMISSED) moved(credited, "open", "sweep")
      else credited
    }

  /** A fix never changes the status. */
  pure def recordFix(v: View, runner: int): View =
    if (v.status != "open" or v.fixes.size() >= MAX_FIXES) refused(v)
    else { ...v, fixes: v.fixes.union(Set({ runner: runner, afterSweep: v.sweeps.length() })), last: Done }

  /** A Sweep can't both find it and no longer find it; one not Open is left as it is. */
  pure def finish(v: View, runner: int, noLongerFinds: bool): View =
    if (running(v, runner).length() == 0) refused(v)
    else {
      val s = running(v, runner)[0]
      val ended = withSweep({ ...v, last: Done }, { ...s, ended: true })
      if (noLongerFinds and s.found) refused(v)
      else if (noLongerFinds and v.status == "open" and verified(v, s))
        moved(
          { ...ended, fixedBy: s.id, confirmed: v.confirmed.union(Set({ sweep: s.id, runner: s.runner, fixes: standing(v) })) },
          "fixed", "sweep"
        )
      else ended
    }

  pure def dismiss(v: View, by: str): View =
    if ((by == "user" or BUG_AGENT_DISMISSES) and v.status == "open") moved(v, "dismissed", by) else refused(v)

  /** By hand only from Dismissed: a Fixed one waits for a Sweep to find it. */
  pure def reopen(v: View, by: str): View =
    if (by == "user" and v.status == "dismissed") moved(v, "open", by) else refused(v)

  pure def apply(v: View, e: Event): View = match e {
    | Start(runner) => start(v, runner)
    | Find(runner) => find(v, runner)
    | RecordFix(runner) => recordFix(v, runner)
    | Finish(f) => finish(v, f.runner, f.noLongerFinds)
    | Dismiss(by) => dismiss(v, by)
    | Reopen(by) => reopen(v, by)
  }

  var view: View
  action init = view' = empty
  action publish(e: Event): bool = view' = apply(view, e)
  action step = {
    nondet runner = RUNNERS.oneOf()
    nondet gone = Set(true, false).oneOf()
    nondet by = Set("user", "agent").oneOf()
    nondet e = Set(
      Start(runner), Find(runner), RecordFix(runner),
      Finish({ runner: runner, noLongerFinds: gone }), Dismiss(by), Reopen(by),
    ).oneOf()
    publish(e)
  }

  /** Fixed only by a Sweep later than every standing fix and on another runner than each. */
  val fixedIsConfirmed = view.confirmed.forall(c => and {
    c.fixes.size() > 0,
    c.fixes.forall(f => f.afterSweep < c.sweep and f.runner != c.runner),
  })
  val fixedOnlyBySweep = view.changes.forall(c => c.now == "fixed" implies (c.by == "sweep" and c.was == "open"))
  /** Only the user dismisses, and only an Open one. */
  val onlyUserDismisses = view.changes.forall(c => c.now == "dismissed" implies (c.by == "user" and c.was == "open"))
  /** A Dismissed one stays Dismissed until the user reopens it. */
  val dismissedStays = view.changes.forall(c => c.was == "dismissed" implies (c.by == "user" and c.now == "open"))
  /** A Fixed one is Open again only because a Sweep found it. */
  val fixedReopensWhenFound = view.changes.forall(c => c.was == "fixed" implies (c.by == "sweep" and c.now == "open"))
  val fixedHasItsSweep = (view.status == "fixed") iff (view.fixedBy > 0)
  val oneRunningEach = RUNNERS.forall(r => running(view, r).length() <= 1)

  val safety = all {
    fixedIsConfirmed, fixedOnlyBySweep, onlyUserDismisses, dismissedStays, fixedReopensWhenFound,
    fixedHasItsSweep, oneRunningEach,
  }

  // States the simulation must reach, or `safety` proves little.
  val witnessFixed = view.status == "fixed"
  val witnessFoundAgain = view.changes.exists(c => c.was == "fixed")
  val witnessDismissedFound = view.status == "dismissed" and view.credits.size() >= 2
  val witnessReopened = view.changes.exists(c => c.was == "dismissed")
  val witnessUnconfirmed = view.status == "open" and view.fixes.size() > 0 and view.sweeps.length() >= 3
}

module vulnerabilities {
  import vulnerabilities_model(BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false).*

  run fixedNeedsAnotherRunnerTest = init
    .then(publish(Start(0))).then(publish(Find(0))).expect(view.status == "open")
    .then(publish(Finish({ runner: 0, noLongerFinds: false })))
    .then(publish(RecordFix(0))).expect(view.status == "open")
    .then(publish(Start(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: true }))).expect(view.status == "open")
    .then(publish(Start(1)))
    .then(publish(Finish({ runner: 1, noLongerFinds: true })))
    .expect(view.status == "fixed" and view.fixedBy == 3 and safety)

  run noFixStaysOpenTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: false })))
    .then(publish(Start(1)))
    .then(publish(Finish({ runner: 1, noLongerFinds: true })))
    .expect(view.status == "open" and view.last == Done and safety)

  run sweepStartedBeforeTheFixCantConfirmTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: false })))
    .then(publish(Start(1)))
    .then(publish(RecordFix(0)))
    .then(publish(Finish({ runner: 1, noLongerFinds: true }))).expect(view.status == "open")
    .then(publish(Start(2)))
    .then(publish(Finish({ runner: 2, noLongerFinds: true })))
    .expect(view.status == "fixed" and view.fixedBy == 3 and safety)

  run foundAgainTheOldFixNoLongerStandsTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: false })))
    .then(publish(RecordFix(0)))
    .then(publish(Start(1)))
    .then(publish(Finish({ runner: 1, noLongerFinds: true }))).expect(view.status == "fixed")
    .then(publish(Reopen("user"))).expect(view.last == Refused and view.status == "fixed")
    .then(publish(Start(2))).then(publish(Find(2)))
    .expect(view.status == "open" and view.fixedBy == 0)
    .then(publish(Finish({ runner: 2, noLongerFinds: false })))
    .then(publish(Start(1)))
    .then(publish(Finish({ runner: 1, noLongerFinds: true })))
    .expect(view.status == "open" and safety)

  run onlyTheUserDismissesTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Dismiss("agent"))).expect(view.last == Refused and view.status == "open")
    .then(publish(Dismiss("user"))).expect(view.status == "dismissed")
    .then(publish(Start(1))).then(publish(Find(1)))
    .expect(view.status == "dismissed" and view.credits == Set(1, 2))
    .then(publish(Reopen("agent"))).expect(view.last == Refused)
    .then(publish(Reopen("user"))).expect(view.status == "open" and safety)

  run findingItContradictsNoLongerFindingItTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: true })))
    .expect(view.last == Refused and running(view, 0).length() == 1 and safety)
}

/** The fixer's own Harness and Model confirms its fix. */
module vulnerabilities_same_runner_mutant {
  import vulnerabilities_model(BUG_SAME_RUNNER_CONFIRMS=true, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false).*

  run confirmsItsOwnFixTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: false })))
    .then(publish(RecordFix(0)))
    .then(publish(Start(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: true })))
    .expect(view.status == "fixed" and not(safety))
}

/** No longer finding it is enough: Fixed with no fix recorded. */
module vulnerabilities_no_fix_mutant {
  import vulnerabilities_model(BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=true, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false).*

  run fixedWithoutAFixTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Finish({ runner: 0, noLongerFinds: false })))
    .then(publish(Start(1)))
    .then(publish(Finish({ runner: 1, noLongerFinds: true })))
    .expect(view.status == "fixed" and not(safety))
}

/** An agent dismisses. */
module vulnerabilities_agent_dismisses_mutant {
  import vulnerabilities_model(BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=true, BUG_FIND_REOPENS_DISMISSED=false).*

  run agentDismissesTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Dismiss("agent")))
    .expect(view.status == "dismissed" and not(safety))
}

/** A Sweep that finds a Dismissed one overrules the user. */
module vulnerabilities_find_reopens_mutant {
  import vulnerabilities_model(BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=true).*

  run findOverrulesTheUserTest = init
    .then(publish(Start(0))).then(publish(Find(0)))
    .then(publish(Dismiss("user")))
    .then(publish(Start(1))).then(publish(Find(1)))
    .expect(view.status == "open" and not(safety))
}
