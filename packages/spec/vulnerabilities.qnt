// -*- mode: Bluespec; -*-
/**
 * Vulnerabilities (ENG-1085, ADR 0123): the statuses and Severities of two records of one
 * flaw in a Workspace, as Sweeps find them, agents record fixes and merge them, and the user
 * dismisses, reopens and merges. The rules:
 * - Fixed only when a Sweep that started after every standing fix, and is independent of
 *   each, no longer finds it. Independent is another Harness, or on one Harness two Models
 *   both known and different: an unknown Model is never independent.
 * - Only the user dismisses and reopens; a Dismissed one stays Dismissed when found again.
 * - ADR 0146: a Constellation's Lead also dismisses, on its own, an Open record a Sweep of its
 *   own Constellation found, while it holds that open Constellation's Lead seat, and never one
 *   the user has reopened. Only the user reopens.
 * - A find reopens a Fixed one only from a Sweep started after the one that made it Fixed.
 * - A merge changes a status only as a reopening would, and never lowers a Severity.
 * - An imported report (ENG-1087) is a Sweep by a scanner, no Harness: it finds, credits and
 *   reopens as any Sweep, but confirms no fix (`checkFix` answers `imported`).
 *
 * The decider is `apps/daemon/src/vulnerabilities/decider.ts`, the rules `checkFix`,
 * `compareModels` and `reopensFixed` in the protocol's `vulnerabilities.ts`, the fold
 * `apps/daemon/src/store/vulnerabilities.ts`; README.md, "Vulnerabilities", maps the names.
 *
 * A runner is a Harness and a Model, with one Agent Session each; Model 0 is unknown (none
 * set, a default, or an alias the Harness resolves). Sweeps are numbered from 1 in the order
 * they start, as `S-<n>` is. A Severity is 1 (lowest) to 2.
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
  /** Models compare as plain values, so an unknown one differs from a known one. */
  const BUG_UNKNOWN_MODEL_CONFIRMS: bool
  /** A merge checks no status: the kept record is Open when either was. */
  const BUG_MERGE_SKIPS_RULES: bool
  /** A Sweep credited twice keeps its last Severity, not its highest. */
  const BUG_LAST_CREDIT_WINS: bool
  /** Any Sweep's find reopens a Fixed one, however early the Sweep started. */
  const BUG_ANY_FIND_REOPENS: bool
  /** Two Fixed records merged keep the kept one's Sweep, even when the other's is later. */
  const BUG_MERGE_KEEPS_ITS_SWEEP: bool
  /** An imported report confirms a fix: a scanner is another Harness than any fix's. */
  const BUG_IMPORT_CONFIRMS: bool
  /** ENG-1639: a fixer's own Subagent, on another Harness, confirms its fix. */
  const BUG_SAME_CHAIN_CONFIRMS: bool
  /** ADR 0146: a Lead dismisses a record no Sweep of its own Constellation found. */
  const BUG_LEAD_ANY_CONSTELLATION: bool
  /** ADR 0146: a Lead dismisses again what the user reopened. */
  const BUG_LEAD_AFTER_REOPEN: bool
  /** ADR 0146: a session that once held the seat, or a closed or paused Constellation's (V-399), still dismisses. */
  const BUG_FORMER_LEAD: bool
  /** ADR 0146: a Sweep the Lead's own session ran gives that Lead authority. */
  const BUG_LEAD_OWN_SWEEP: bool
  /** ADR 0146 (V-355): any credit (a later re-find or merge) gives a Lead authority, not only the first. */
  const BUG_LEAD_ANY_CREDIT: bool
  /** ADR 0146 (V-357): a former Lead's Sweep counts for its successor after hand-over. */
  const BUG_LEAD_FORMER_SWEEP: bool
  /** ADR 0146 (V-406): a Lead dismisses a record another open Constellation's Count Loop counts. */
  const BUG_LEAD_OTHER_LOOP: bool
  /** ADR 0146 (V-412): a Loop's reports list only its own Constellation's Lead dismissals, not every one in its library. */
  const BUG_LOOP_LISTS_OWN_ONLY: bool

  /** V-413: a Lead resumes a Constellation the user paused. */
  const BUG_LEAD_RESUMES: bool

  type Runner = { harness: int, model: int }

  pure val OPUS: Runner = { harness: 0, model: 1 }
  pure val SONNET: Runner = { harness: 0, model: 2 }
  /** A session on the first Harness's default: its Model is unknown. */
  pure val DEFAULTED: Runner = { harness: 0, model: 0 }
  /** Another Harness, on its default. */
  pure val CODEX: Runner = { harness: 1, model: 0 }
  /** A scanner whose report is imported (`Sweep.source`): no Harness, no Model. */
  pure val SCANNER: Runner = { harness: -1, model: 0 }
  /** A Subagent of OPUS's session, on another Harness than its parent. */
  pure val HELPER: Runner = { harness: 1, model: 3 }
  pure val RUNNERS = Set(OPUS, SONNET, DEFAULTED, CODEX, HELPER, SCANNER)
  /** `sameChain`: whether two runners' sessions act for one another; each acts for itself. */
  pure def sameChain(a: Runner, b: Runner): bool = a == b or Set(a, b) == Set(OPUS, HELPER)
  pure val RECORDS = Set(1, 2)
  pure val SEVERITIES = Set(1, 2)
  /**
   * ADR 0146: two Constellations. A runner's session works an Attempt of one (its Sweeps are
   * stamped with it, `constellationSweeps`), or of none. Sessions 10 to 13 hold Lead seats.
   */
  pure val CONSTELLATIONS = Set(1, 2)
  pure val LEAD_SESSIONS = Set(10, 11, 12, 13)
  pure def worksFor(r: Runner): int = if (r == OPUS or r == SONNET) 1 else if (r == CODEX) 2 else 0
  /**
   * SONNET runs in session 10, the first Lead of Constellation 1, as in a Gate Attempt of its
   * own (`stampedBy`); every other runner is a worker's session (0).
   */
  pure def sessionOf(r: Runner): int = if (r == SONNET) 10 else 0
  /** Checkout/Round visibility and a Count Loop's reading (ADR 0129). */
  type Checkout = { path: int, generation: int }
  type ScopedRecord = { id: int, checkout: Checkout, review: int, side: int, round: int,
                        open: bool, severity: int, preExisting: bool, labelVerified: bool, observationsVerified: bool,
                        agreed: bool }

  pure def heldBy(author: int, authorSide: int, written: int,
                  review: int, side: int, round: int, phase: str): bool =
    phase != "settled" and review > 0 and author == review and authorSide != side and written >= round

  /** Pair membership and the open Round stamp a write, not the author's Attempt. */
  pure def writeRound(member: bool, current: int, phase: str): int =
    if (member and phase != "settled") current else 0

  /** Follow a merge only after its write becomes visible; Sweep references use the same ids. */
  pure def mergeTarget(id: int, from: int, into: int, held: bool): int =
    if (held or id != from) id else into

  pure def visibleIn(r: ScopedRecord, checkout: Checkout, review: int, side: int, round: int, phase: str): bool = {
    val paired = review > 0 and r.review == review
    val related = paired and (phase != "betweenRounds" or r.round < round)
    and { r.checkout == checkout or related, not(heldBy(r.review, r.side, r.round, review, side, round, phase)) }
  }

  /** Replay one shared record's visible contributions in event order. */
  type Contribution = { review: int, side: int, round: int, field: str, value: int }
  type Contents = { suggestion: int, additions: Set[(str, int)] }

  pure def readContents(writes: List[Contribution], review: int, side: int, round: int, phase: str): Contents =
    writes.foldl({ suggestion: 0, additions: Set() }, (seen, write) =>
      if (heldBy(write.review, write.side, write.round, review, side, round, phase)) seen
      else if (write.field == "suggestion") { ...seen, suggestion: write.value }
      else { ...seen, additions: seen.additions.union(Set((write.field, write.value))) })

  /** Decide against the caller's Open record, then apply the intent in each replay independently. */
  pure def openWrite(visibleOpen: bool, storedOpen: bool): { accepted: bool, applied: bool } =
    { accepted: visibleOpen, applied: visibleOpen and storedOpen }

  pure def finishViews(visibleCanConfirm: bool, storedCanConfirm: bool): { visible: bool, stored: bool } =
    { visible: visibleCanConfirm, stored: visibleCanConfirm and storedCanConfirm }

  pure def normalizedMissing(found: Set[int], missing: Set[int], from: int, into: int): Set[int] =
    missing.map(id => mergeTarget(id, from, into, false))
      .exclude(found.map(id => mergeTarget(id, from, into, false)))

  /** Either post-write list can exceed the cap, but the refusal does not distinguish them. */
  pure def pairedBudget(visible: int, stored: int, cap: int): str =
    if (visible > cap or stored > cap) "too-large" else "accepted"

  /** Only an original report can be matched without being shown. */
  pure def matchesDraft(visible: Contents, fingerprint: int, hiddenFirstReport: Set[int]): bool =
    visible.additions.contains(("fingerprint", fingerprint)) or hiddenFirstReport.contains(fingerprint)

  /** Known prior history shares Fixed status but not unshared confirming Sweep details. */
  pure def showsFixed(confirmationVisible: bool, publishedRecord: bool): bool =
    confirmationVisible or publishedRecord

  pure def verifiedLabel(r: ScopedRecord): bool =
    r.preExisting and r.labelVerified and r.observationsVerified

  /** One find of a labelled record: whose chain of sessions made it, and in which Round (0: none). */
  type LabelFind = { chain: int, round: int }

  /** ENG-1806: a second party is another chain's find in a Round the recorder found it in, or the Lead. */
  pure def secondParty(recorder: int, finds: Set[LabelFind], leadAgreed: bool): bool =
    leadAgreed or finds.exists(own => and {
      own.chain == recorder, own.round > 0,
      finds.exists(other => other.chain != recorder and other.round == own.round),
    })

  pure def afterFind(r: ScopedRecord, observationAtBase: bool, checked: bool): ScopedRecord =
    { ...r, preExisting: r.preExisting and (not(checked) or observationAtBase),
      observationsVerified: r.observationsVerified and checked and observationAtBase }

  pure def currentVulnerabilityCount(readingRevision: int, journalRevision: int): bool =
    readingRevision == journalRevision

  type LoopOrigin = { constellation: int, loop: int, round: int }

  pure def workerSweepOrigin(attempt: { worker: int, checkout: Checkout, started: int, ended: int, origin: LoopOrigin },
                             sweep: { worker: int, checkout: Checkout, started: int }): LoopOrigin =
    if (sweep.worker == attempt.worker and sweep.checkout == attempt.checkout and sweep.started >= attempt.started)
      attempt.origin
    else { constellation: 0, loop: 0, round: 0 }

  /** A stamped worker Sweep does not need its checkout once it has been recorded. */
  pure def unpairedInLoop(origin: LoopOrigin, constellation: int, loop: int): bool =
    origin.constellation == constellation and origin.loop == loop

  pure def blocksLoop(r: ScopedRecord, threshold: int): bool =
    r.open and r.severity >= threshold and not(verifiedLabel(r) and r.agreed)

  pure def reportedAtExit(r: ScopedRecord): bool =
    r.open and (r.severity == 1 or verifiedLabel(r))

  type AcceptedChange = { task: int, loop: int, round: int, base: int, head: int }

  /**
   * Replay freezes membership at Accept, including for events written before it was stamped.
   * `covered` holds the Tasks outside the Loop whose changes its dependencies rest on (ENG-1348).
   */
  pure def acceptedChanges(acceptances: Set[AcceptedChange], loop: int, covered: Set[int]): Set[(int, int)] =
    acceptances.filter(a => (a.loop == loop or covered.contains(a.task)) and a.base != a.head)
      .map(a => (a.base, a.head))

  pure val MAX_SWEEPS = 6
  pure val MAX_FIXES = 2

  /** Independent observations are stored even when another Sweep already confirmed the fix. */
  type Sweep = { id: int, runner: Runner, ended: bool, found: Set[int], noLongerFound: Set[int], constellation: int, session: int }
  /** `afterSweep` is the number of the newest Sweep when the fix was recorded. */
  type Fix = { runner: Runner, afterSweep: int }
  type Record = {
    /** `none` (not recorded yet), `open`, `fixed` or `dismissed`. */
    status: str,
    /** Each Sweep that found it, with the Severity it gave. */
    credits: int -> int,
    /** ADR 0146 (V-355): the first recording Sweep of this record and every record merged into it. */
    firstSweeps: Set[int],
    fixes: Set[Fix],
    /** The Sweep that made it Fixed; 0 unless Fixed. */
    fixedBy: int,
    /** The record it was merged into; 0 while it stands. */
    mergedInto: int,
    // Ghosts: the highest Severity a Sweep ever gave it, or a record merged into it; and
    // the latest Sweep that made it, or a Fixed record merged into it, Fixed (0 unless Fixed).
    peak: int,
    confirmedBy: int,
    /** ADR 0146: the user reopened it, by hand or by a merge; from then on only the user dismisses. */
    reopenedByUser: bool,
    /** ADR 0146 (V-356): true while standing Dismissed by a Lead (not the user). */
    leadDismissed: bool,
    /** V-412: the Constellation whose Lead's dismissal stands (`lastLeadDismissal`), or 0. */
    leadBy: int,
  }
  /**
   * A status change: who made it (`user`, `agent`, or `sweep` for a find or a finish), the
   * Sweep whose find it rests on, and the latest Sweep that had made it Fixed (0: none).
   */
  type Change = { record: int, was: str, now: str, by: str, sweep: int, fixedBy: int }
  type Outcome = Nothing | Done | Refused
  type View = {
    records: int -> Record,
    sweeps: List[Sweep],
    last: Outcome,
    // Ghosts: every status change; for each time one became Fixed, the Sweep and the fixes
    // that stood; why a Sweep that no longer found one left it Open; a find that reopened nothing.
    changes: Set[Change],
    confirmed: Set[{ sweep: int, runner: Runner, fixes: Set[Fix] }],
    leftOpen: Set[str],
    lateFind: bool,
    /** Each Constellation's Lead seat holder, and whether it is still open (not completed or archived). */
    seats: int -> int,
    closed: Set[int],
    /** V-399: a paused Constellation's seat is shut until Resume. */
    paused: Set[int],
    /** V-413: the paused ones the user paused (`Constellation.pausedBy`), and a ghost: a Lead ended one's pause. */
    pausedByUser: Set[int],
    leadEndedUsers: bool,
    // Ghosts: every session that ever held each seat; each Lead dismissal, with what held then.
    formerLeads: Set[(int, int)],
    leadDismissals: Set[{
      record: int, constellation: int, session: int,
      firstCredited: Set[int], firstByOthers: Set[int],
      reopenedBefore: bool, seated: bool,
      /** V-406: other open Constellations whose Count Loop counted it, so would drop unlisted. */
      otherLoops: Set[int],
    }],
  }

  type Event =
    /** `sweep_start` by a runner's session. */
    | Start(Runner)
    /** `vulnerability_record` in the runner's running Sweep: recorded, or found again. */
    | Find({ runner: Runner, record: int, severity: int })
    /** `vulnerability_update { fix }` by a runner's session. */
    | RecordFix({ runner: Runner, record: int })
    /** `sweep_finish`; `gone` is the record in `noLongerFinds`, or 0. */
    | Finish({ runner: Runner, gone: int })
    /** `vulnerabilities.dismiss`, or an agent trying the same. */
    | Dismiss({ by: str, record: int })
    | Reopen({ by: str, record: int })
    /** `vulnerabilities.merge`, or `vulnerability_update { duplicateOf }`. */
    | Merge({ by: str, dup: int, into: int })
    /** `vulnerability_dismiss` by `session`; the commit binds it to a seat (`leadOf`) or refuses. */
    | LeadDismiss({ session: int, record: int })
    /** `set_state { HandOver }`: the seat passes to another session (`LeadChanged`). */
    | HandOver({ constellation: int, successor: int })
    /** `set_state { Complete | Archive }` (`ConstellationStateChanged`). */
    | Close({ by: str, constellation: int })
    /** `set_state { Pause }` and `{ Resume }` (`ConstellationStateChanged`). */
    | Pause({ by: str, constellation: int })
    | Resume({ by: str, constellation: int })

  pure val blank: Record = {
    status: "none", credits: Map(), firstSweeps: Set(), fixes: Set(), fixedBy: 0, mergedInto: 0, peak: 0, confirmedBy: 0,
    reopenedByUser: false, leadDismissed: false, leadBy: 0,
  }
  pure val empty: View = {
    records: Map(1 -> blank, 2 -> blank), sweeps: [], last: Nothing,
    changes: Set(), confirmed: Set(), leftOpen: Set(), lateFind: false,
    seats: Map(1 -> 10, 2 -> 11), closed: Set(), paused: Set(), pausedByUser: Set(), leadEndedUsers: false,
    formerLeads: Set((1, 10), (2, 11)), leadDismissals: Set(),
  }

  pure def highest(a: int, b: int): int = if (a > b) a else b
  pure def running(v: View, runner: Runner): List[Sweep] =
    v.sweeps.select(s => s.runner == runner and not(s.ended))
  /** The record an id names now: itself, or the one it was merged into. */
  pure def named(v: View, id: int): int =
    if (v.records.get(id).mergedInto > 0) v.records.get(id).mergedInto else id
  pure def lastFound(r: Record): int = r.credits.keys().fold(0, (latest, s) => highest(latest, s))
  /** `highestSeverity`: the highest any credited Sweep gave. */
  pure def severity(r: Record): int =
    r.credits.keys().fold(0, (most, s) => highest(most, r.credits.get(s)))
  /** `standingFixes`: the fixes recorded since a Sweep last found it. */
  pure def standing(r: Record): Set[Fix] = r.fixes.filter(f => f.afterSweep >= lastFound(r))

  /** An imported Sweep's runner: `Sweep.harness` is null. */
  pure def imported(r: Runner): bool = r.harness < 0
  /** `compareModels` is `distinct`, or the Harnesses differ. */
  pure def independent(a: Runner, b: Runner): bool =
    a.harness != b.harness or (a.model > 0 and b.model > 0 and a.model != b.model)
  /** What the decider takes for independent. */
  pure def passes(a: Runner, b: Runner): bool =
    if (BUG_SAME_RUNNER_CONFIRMS) true
    else if (BUG_UNKNOWN_MODEL_CONFIRMS) a != b
    else independent(a, b)
  /** `checkFix` is `verified`. */
  pure def verified(r: Record, s: Sweep): bool = and {
    BUG_IMPORT_CONFIRMS or not(imported(s.runner)),
    BUG_NO_FIX_NEEDED or standing(r).size() > 0,
    standing(r).forall(f => f.afterSweep < s.id),
    standing(r).forall(f => passes(f.runner, s.runner)),
    BUG_SAME_RUNNER_CONFIRMS or BUG_SAME_CHAIN_CONFIRMS or standing(r).forall(f => not(sameChain(f.runner, s.runner))),
  }
  /** `checkFix` otherwise: why the Sweep leaves it Open. */
  pure def unverified(r: Record, s: Sweep): str =
    if (imported(s.runner)) "imported"
    else if (standing(r).size() == 0) "no-fix"
    else if (standing(r).exists(f => f.afterSweep >= s.id)) "not-later"
    else if (standing(r).exists(f => f.runner == s.runner and f.runner.model > 0)) "same-harness-and-model"
    else if (standing(r).exists(f => not(independent(f.runner, s.runner)))) "unknown-model"
    else "same-chain"

  /** `joinCredits`: a Sweep credited twice keeps the higher Severity. */
  pure def credit(credits: int -> int, sweep: int, given: int): int -> int =
    if (credits.keys().contains(sweep) and credits.get(sweep) > given and not(BUG_LAST_CREDIT_WINS)) credits
    else credits.put(sweep, given)
  pure def joined(dup: int -> int, into: int -> int): int -> int =
    into.keys().fold(dup, (held, s) => credit(held, s, into.get(s)))

  pure def refused(v: View): View = { ...v, last: Refused }
  pure def withRecord(v: View, id: int, r: Record): View = { ...v, records: v.records.set(id, r) }
  pure def withSweep(v: View, changed: Sweep): View =
    { ...v, sweeps: v.sweeps.foldl([], (acc, s) => acc.append(if (s.id == changed.id) changed else s)) }
  /** The status change of one record, noted with who made it and the find it rests on. */
  pure def moved(v: View, id: int, now: str, by: str, sweep: int): View = {
    val r = v.records.get(id)
    {
      ...v,
      records: v.records.set(id, {
        ...r, status: now, fixedBy: if (now == "fixed") sweep else 0, confirmedBy: if (now == "fixed") sweep else 0,
        leadDismissed: now == "dismissed" and by == "lead",
        leadBy: if (now == "dismissed" and by == "lead") r.leadBy else 0,
      }),
      changes: v.changes.union(Set({ record: id, was: r.status, now: now, by: by, sweep: sweep, fixedBy: r.confirmedBy })),
      last: Done,
    }
  }

  /** One running Sweep per session. */
  pure def start(v: View, runner: Runner): View =
    if (running(v, runner).length() > 0 or v.sweeps.length() >= MAX_SWEEPS) refused(v)
    else {
      ...v,
      sweeps: v.sweeps.append({
        id: v.sweeps.length() + 1, runner: runner, ended: false, found: Set(), noLongerFound: Set(),
        constellation: worksFor(runner), session: sessionOf(runner),
      }),
      last: Done,
    }

  /**
   * The Sweep is credited whatever the status. A Fixed one reopens only when the Sweep
   * started after the one that made it Fixed (`reopensFixed`); a Dismissed one never.
   */
  pure def find(v: View, runner: Runner, record: int, given: int): View =
    if (running(v, runner).length() == 0) refused(v)
    else {
      val s = running(v, runner)[0]
      val id = named(v, record)
      val r = v.records.get(id)
      val firstSweeps = if (r.status == "none") Set(s.id) else r.firstSweeps
      val credited = withSweep(
        withRecord({ ...v, last: Done }, id, { ...r, credits: credit(r.credits, s.id, given), firstSweeps: firstSweeps, peak: highest(r.peak, given) }),
        { ...s, found: s.found.union(Set(id)) }
      )
      if (r.status == "none") moved(credited, id, "open", "sweep", s.id)
      else if (r.status == "fixed" and (s.id > r.fixedBy or BUG_ANY_FIND_REOPENS)) moved(credited, id, "open", "sweep", s.id)
      else if (r.status == "fixed") { ...credited, lateFind: true }
      else if (r.status == "dismissed" and BUG_FIND_REOPENS_DISMISSED) moved(credited, id, "open", "sweep", s.id)
      else credited
    }

  /** A fix never changes the status; a scanner records none. */
  pure def recordFix(v: View, runner: Runner, record: int): View = {
    val id = named(v, record)
    val r = v.records.get(id)
    if (imported(runner) or r.status != "open" or r.fixes.size() >= MAX_FIXES) refused(v)
    else withRecord({ ...v, last: Done }, id, { ...r, fixes: r.fixes.union(Set({ runner: runner, afterSweep: v.sweeps.length() })) })
  }

  /** A Sweep can't both find it and no longer find it; only an Open record can become Fixed. */
  pure def finish(v: View, runner: Runner, gone: int): View =
    if (running(v, runner).length() == 0) refused(v)
    else {
      val s = running(v, runner)[0]
      val id = if (gone == 0) 0 else named(v, gone)
      val status = if (id == 0) "none" else v.records.get(id).status
      val observed = if (status == "open" or status == "fixed") Set(id) else Set()
      val ended = withSweep({ ...v, last: Done }, { ...s, ended: true, noLongerFound: observed })
      if (id == 0) ended
      else if (s.found.contains(id)) refused(v)
      else if (status != "open") ended
      else if (verified(v.records.get(id), s))
        moved(
          { ...ended, confirmed: v.confirmed.union(Set({ sweep: s.id, runner: s.runner, fixes: standing(v.records.get(id)) })) },
          id, "fixed", "sweep", s.id
        )
      else { ...ended, leftOpen: v.leftOpen.union(Set(unverified(v.records.get(id), s))) }
    }

  pure def dismiss(v: View, by: str, record: int): View =
    if ((by == "user" or BUG_AGENT_DISMISSES) and v.records.get(named(v, record)).status == "open")
      moved(v, named(v, record), "dismissed", by, 0)
    else refused(v)

  /** By hand only from Dismissed: a Fixed one waits for a later Sweep to find it. The user's mark stays. */
  pure def reopen(v: View, by: str, record: int): View =
    if (by == "user" and v.records.get(named(v, record)).status == "dismissed") {
      val id = named(v, record)
      val reopened = moved(v, id, "open", by, 0)
      withRecord(reopened, id, { ...reopened.records.get(id), reopenedByUser: true })
    }
    else refused(v)

  /** Whether Sweep `s` is attributed to Constellation `c`, excluding every session that is or was its Lead. */
  pure def sweepCountsFor(v: View, s: int, c: int, session: int): bool = {
    val sw = v.sweeps[s - 1]
    val ownLead =
      if (BUG_LEAD_OWN_SWEEP) false
      else if (BUG_LEAD_FORMER_SWEEP) sw.session == session
      else v.formerLeads.contains((c, sw.session))
    sw.constellation == c and not(ownLead)
  }

  /** Constellations whose Sweeps first recorded `r` and every record merged into it (regardless of who ran them). */
  pure def firstCreditedTo(v: View, r: Record): Set[int] =
    CONSTELLATIONS.filter(c =>
      r.firstSweeps.size() > 0 and r.firstSweeps.forall(s => v.sweeps[s - 1].constellation == c))

  /** As `firstCreditedTo`, leaving out every Sweep run by any session that is or ever was `c`'s Lead. */
  pure def firstCreditedByOthers(v: View, r: Record): Set[int] =
    CONSTELLATIONS.filter(c =>
      r.firstSweeps.size() > 0 and r.firstSweeps.forall(s =>
        v.sweeps[s - 1].constellation == c and not(v.formerLeads.contains((c, v.sweeps[s - 1].session)))))

  /** What the decider checks for `r` (may carry a mutant bug). */
  pure def deciderCredited(v: View, r: Record, session: int): Set[int] =
    if (BUG_LEAD_ANY_CREDIT)
      CONSTELLATIONS.filter(c => r.credits.keys().exists(s => sweepCountsFor(v, s, c, session)))
    else
      CONSTELLATIONS.filter(c =>
        r.firstSweeps.size() > 0 and r.firstSweeps.forall(s => sweepCountsFor(v, s, c, session)))

  /**
   * ADR 0146 (V-406, `heldByAnotherLoop`): the open Constellations whose Count Loop counts `r`.
   * A Loop's library holds its own Constellation's finds and every unstamped Sweep's (`loopBook`).
   */
  pure def countingLoops(v: View, r: Record): Set[int] =
    CONSTELLATIONS.filter(c => not(v.closed.contains(c)) and r.credits.keys().exists(s =>
      v.sweeps[s - 1].constellation == c or v.sweeps[s - 1].constellation == 0))

  /**
   * ADR 0146 (`leadOf`, `leadDismiss`): the session must hold the seat of an open, unpaused Constellation
   * whose Sweeps first found the record (and everything merged into it), excluding Sweeps run by
   * any session that is or was its Lead, while Open and never reopened by the user.
   */
  pure def leadDismiss(v: View, session: int, record: int): View = {
    val id = named(v, record)
    val r = v.records.get(id)
    val seated = CONSTELLATIONS.filter(c =>
      v.seats.get(c) == session and not(v.closed.contains(c)) and not(v.paused.contains(c)))
    val bound = if (BUG_FORMER_LEAD) CONSTELLATIONS.filter(c => v.formerLeads.contains((c, session))) else seated
    val credited = deciderCredited(v, r, session)
    val scoped = if (BUG_LEAD_ANY_CONSTELLATION) bound else bound.intersect(credited)
    // The first seat whose Constellation first found it, as `seatFor` picks.
    val c = scoped.fold(0, (a, b) => if (a == 0 or b < a) b else a)
    val otherLoops = countingLoops(v, r).exclude(Set(c))
    if (scoped.size() == 0 or r.status != "open" or (r.reopenedByUser and not(BUG_LEAD_AFTER_REOPEN))) refused(v)
    else if (otherLoops.size() > 0 and not(BUG_LEAD_OTHER_LOOP)) refused(v)
    else {
      val noted = {
        ...v,
        leadDismissals: v.leadDismissals.union(Set({
          record: id, constellation: c, session: session,
          firstCredited: firstCreditedTo(v, r),
          firstByOthers: firstCreditedByOthers(v, r),
          reopenedBefore: r.reopenedByUser, seated: seated.contains(c),
          otherLoops: otherLoops,
        })),
      }
      moved(withRecord(noted, id, { ...r, leadBy: c }), id, "dismissed", "lead", 0)
    }
  }

  /**
   * V-412 (`libraryLeadDismissals`): whether Constellation `c`'s Count Loop reports list record
   * `id` as a Lead's dismissal. They list every one standing in its library, whoever's Lead made it.
   */
  pure def loopLists(v: View, c: int, id: int): bool = {
    val r = v.records.get(id)
    and {
      r.leadDismissed,
      countingLoops(v, r).contains(c),
      not(BUG_LOOP_LISTS_OWN_ONLY) or r.leadBy == c,
    }
  }

  pure def handOver(v: View, c: int, successor: int): View =
    if (v.closed.contains(c) or v.seats.get(c) == successor) refused(v)
    else { ...v, seats: v.seats.set(c, successor), formerLeads: v.formerLeads.union(Set((c, successor))), last: Done }

  /**
   * V-520 (`endPause` in `engine/constellation.ts`): only the user closes what the user paused, by
   * Complete or by accepting the final Task. Closing keeps `pausedByUser`: no event follows it.
   */
  pure def close(v: View, by: str, c: int): View =
    if (v.closed.contains(c)) refused(v)
    else if (by != "user" and v.pausedByUser.contains(c) and not(BUG_LEAD_RESUMES)) refused(v)
    else {
      ...v, closed: v.closed.union(Set(c)), last: Done,
      leadEndedUsers: v.leadEndedUsers or (by != "user" and v.pausedByUser.contains(c)),
    }

  pure def pause(v: View, by: str, c: int): View =
    if (v.closed.contains(c) or (v.paused.contains(c) and by != "user")) refused(v)
    else {
      ...v, paused: v.paused.union(Set(c)), last: Done,
      pausedByUser: if (by == "user") v.pausedByUser.union(Set(c)) else v.pausedByUser,
    }

  /** V-413 (`endPause` in `engine/constellation.ts`): only the user resumes what the user paused. */
  pure def resume(v: View, by: str, c: int): View =
    if (v.closed.contains(c) or not(v.paused.contains(c))) refused(v)
    else if (by != "user" and v.pausedByUser.contains(c) and not(BUG_LEAD_RESUMES)) refused(v)
    else {
      ...v, paused: v.paused.exclude(Set(c)), pausedByUser: v.pausedByUser.exclude(Set(c)), last: Done,
      leadEndedUsers: v.leadEndedUsers or (by != "user" and v.pausedByUser.contains(c)),
    }

  /**
   * `mergeReopens`: records of one status merge freely. A Dismissed one merges with another
   * status for the user alone, never with a Fixed one; an Open and a Fixed one merge only
   * when a Sweep started after the fix was confirmed found the Open one. The result is Open.
   */
  pure def mergeable(by: str, f: Record, t: Record): bool = {
    val open = if (f.status == "open") f else t
    val fixed = if (f.status == "fixed") f else t
    if (BUG_MERGE_SKIPS_RULES) true
    else if (by != "user" and ((f.status == "dismissed" and f.leadDismissed) or (t.status == "dismissed" and t.leadDismissed))) false
    else if (f.status == t.status) true
    else if (f.status == "dismissed" or t.status == "dismissed")
      by == "user" and f.status != "fixed" and t.status != "fixed"
    else lastFound(open) > fixed.fixedBy
  }

  /** `into` takes what `dup` holds; `dup` points at it. Both records' changes are noted. */
  pure def merge(v: View, by: str, dup: int, into: int): View = {
    val f = v.records.get(dup)
    val t = v.records.get(into)
    if (dup == into or f.mergedInto > 0 or t.mergedInto > 0 or f.status == "none" or t.status == "none") refused(v)
    else if (not(mergeable(by, f, t))) refused(v)
    else {
      val now = if (f.status == "open" or t.status == "open") "open" else t.status
      val found = lastFound(if (f.status == "open") f else t)
      val kept = {
        status: now, credits: joined(f.credits, t.credits), firstSweeps: f.firstSweeps.union(t.firstSweeps),
        fixes: f.fixes.union(t.fixes),
        // Two Fixed records: the later confirming Sweep stands.
        fixedBy: if (now != "fixed") 0 else if (BUG_MERGE_KEEPS_ITS_SWEEP) t.fixedBy else highest(f.fixedBy, t.fixedBy),
        mergedInto: 0, peak: highest(f.peak, t.peak),
        confirmedBy: if (now == "fixed") highest(f.confirmedBy, t.confirmedBy) else 0,
        // A merge that leaves a Dismissed one's flaw Open is the user's reopen.
        reopenedByUser: f.reopenedByUser or t.reopenedByUser
          or (now == "open" and (f.status == "dismissed" or t.status == "dismissed")),
        leadDismissed: now == "dismissed" and t.leadDismissed,
        leadBy: if (now == "dismissed" and t.leadDismissed) t.leadBy else 0,
      }
      val noted = Set(
        { record: dup, was: f.status, now: now, by: by, sweep: found, fixedBy: f.confirmedBy },
        { record: into, was: t.status, now: now, by: by, sweep: found, fixedBy: t.confirmedBy },
      ).filter(c => c.was != c.now)
      {
        ...v,
        records: v.records.set(into, kept).set(dup, { ...f, mergedInto: into }),
        sweeps: v.sweeps.foldl([], (acc, s) =>
          acc.append(if (s.found.contains(dup)) { ...s, found: s.found.exclude(Set(dup)).union(Set(into)) } else s)),
        changes: v.changes.union(noted),
        last: Done,
      }
    }
  }

  pure def apply(v: View, e: Event): View = match e {
    | Start(runner) => start(v, runner)
    | Find(f) => find(v, f.runner, f.record, f.severity)
    | RecordFix(f) => recordFix(v, f.runner, f.record)
    | Finish(f) => finish(v, f.runner, f.gone)
    | Dismiss(d) => dismiss(v, d.by, d.record)
    | Reopen(r) => reopen(v, r.by, r.record)
    | Merge(m) => merge(v, m.by, m.dup, m.into)
    | LeadDismiss(d) => leadDismiss(v, d.session, d.record)
    | HandOver(h) => handOver(v, h.constellation, h.successor)
    | Close(c) => close(v, c.by, c.constellation)
    | Pause(p) => pause(v, p.by, p.constellation)
    | Resume(r) => resume(v, r.by, r.constellation)
  }

  var view: View
  action init = view' = empty
  action publish(e: Event): bool = view' = apply(view, e)
  // `kind` weights the events: starting, finding and finishing Sweeps come up most.
  action step = {
    nondet runner = RUNNERS.oneOf()
    nondet record = RECORDS.oneOf()
    nondet other = RECORDS.oneOf()
    nondet given = SEVERITIES.oneOf()
    nondet gone = Set(0, 1, 2).oneOf()
    nondet by = Set("user", "agent").oneOf()
    nondet kind = 0.to(17).oneOf()
    nondet session = LEAD_SESSIONS.oneOf()
    nondet constellation = CONSTELLATIONS.oneOf()
    val e =
      if (kind < 3) Start(runner)
      else if (kind < 6) Find({ runner: runner, record: record, severity: given })
      else if (kind < 8) RecordFix({ runner: runner, record: record })
      else if (kind < 11) Finish({ runner: runner, gone: gone })
      else if (kind == 11) Dismiss({ by: by, record: record })
      else if (kind == 12) Reopen({ by: by, record: record })
      else if (kind == 13) Merge({ by: by, dup: record, into: other })
      else if (kind < 16) LeadDismiss({ session: session, record: record })
      else if (kind == 16) HandOver({ constellation: constellation, successor: session })
      // Close, Pause and Resume share one slot (and `gone`'s draw), so the rest keep their weights.
      else if (gone == 0) Close({ by: by, constellation: constellation })
      else if (gone == 1) Pause({ by: by, constellation: constellation })
      else Resume({ by: by, constellation: constellation })
    publish(e)
  }

  pure val STANDING = Set(1, 2)
  val live = STANDING.filter(id => view.records.get(id).mergedInto == 0)

  /** Fixed only by a Sweep later than every standing fix and independent of each. */
  val fixedIsConfirmed = view.confirmed.forall(c => and {
    c.fixes.size() > 0,
    c.fixes.forall(f => and {
      f.afterSweep < c.sweep, independent(f.runner, c.runner), not(sameChain(f.runner, c.runner)),
    }),
  })
  /** Nothing but a Sweep's finish makes one Fixed: no merge does. */
  val fixedOnlyBySweep = view.changes.forall(c => c.now == "fixed" implies (c.by == "sweep" and c.was == "open"))
  /** Only the user or a Lead dismisses, and only an Open one: no merge and no other agent does. */
  val onlyUserDismisses = view.changes.forall(c =>
    c.now == "dismissed" implies ((c.by == "user" or c.by == "lead") and c.was == "open"))
  /** ADR 0146 (V-355): a Lead dismissed only a record (and everything merged into it) first found by its own Constellation. */
  val leadOnlyOwnRecords = view.leadDismissals.forall(d => d.firstCredited.contains(d.constellation))
  /** ADR 0146: no Lead dismissed a record after the user reopened it. */
  val userReopenIsFinal = view.leadDismissals.forall(d => not(d.reopenedBefore))
  /** ADR 0146: each Lead dismissal came from the session then holding that open Constellation's seat. */
  val leadIsSeated = view.leadDismissals.forall(d => d.seated)
  /** ADR 0146 (V-357): no Lead dismissed a record first found by any session that is or was its Constellation's Lead. */
  val leadNotByItsOwnSweeps = view.leadDismissals.forall(d => d.firstByOthers.contains(d.constellation))
  /**
   * ADR 0146 (V-406, V-412): no Lead dismissal lowers a Loop's count unless that Loop's reports
   * list it: none is made under another open Loop, and at every moment each Loop lists every one
   * standing in its library, including what reaches it after the dismissal (a later Loop or find).
   */
  val leadDismissalListedByEveryLoop = and {
    view.leadDismissals.forall(d => d.otherLoops.size() == 0),
    live.forall(id => view.records.get(id).leadDismissed implies
      countingLoops(view, view.records.get(id)).forall(c => loopLists(view, c, id))),
  }
  /** A Dismissed one stays Dismissed until the user reopens it, by hand or by merging. */
  val dismissedStays = view.changes.forall(c => c.was == "dismissed" implies (c.by == "user" and c.now == "open"))
  /** A Fixed one is Open again only on a find by a Sweep started after every Sweep that fixed it. */
  val fixedReopensOnLaterFind = view.changes.forall(c => c.was == "fixed" implies (c.now == "open" and c.sweep > c.fixedBy))
  /** No record and no merge lowers a Severity. */
  val severityNeverDrops = live.forall(id => severity(view.records.get(id)) == view.records.get(id).peak)
  val fixedHasItsSweep = live.forall(id => (view.records.get(id).status == "fixed") iff (view.records.get(id).fixedBy > 0))
  val oneRunningEach = RUNNERS.forall(r => running(view, r).length() <= 1)
  /** An imported report never made one Fixed. */
  val importConfirmsNothing = view.confirmed.forall(c => not(imported(c.runner)))

  /** V-413: a pause of the user's ends only by the user, whether resumed or closed (V-520). */
  val userPauseHolds = not(view.leadEndedUsers)

  val safety = all {
    userPauseHolds,
    fixedIsConfirmed, fixedOnlyBySweep, onlyUserDismisses, dismissedStays, fixedReopensOnLaterFind,
    severityNeverDrops, fixedHasItsSweep, oneRunningEach, importConfirmsNothing,
    leadOnlyOwnRecords, userReopenIsFinal, leadIsSeated, leadNotByItsOwnSweeps,
    leadDismissalListedByEveryLoop,
  }

  // States the simulation must reach, or `safety` proves little.
  val witnessFixed = live.exists(id => view.records.get(id).status == "fixed")
  val witnessFoundAgain = view.changes.exists(c => c.was == "fixed" and c.by == "sweep")
  val witnessDismissedFound = live.exists(id =>
    view.records.get(id).status == "dismissed" and view.records.get(id).credits.keys().size() >= 2)
  val witnessReopened = view.changes.exists(c => c.was == "dismissed")
  val witnessUnknownModel = view.leftOpen.contains("unknown-model")
  val witnessSameModel = view.leftOpen.contains("same-harness-and-model")
  val witnessSameChain = view.leftOpen.contains("same-chain")
  val witnessLateFind = view.lateFind
  val witnessMerged = STANDING.exists(id => view.records.get(id).mergedInto > 0)
  val witnessMergeReopened = view.changes.exists(c => c.was != "open" and c.now == "open" and c.by != "sweep" and c.sweep > 0)
  val witnessImportLeftOpen = view.leftOpen.contains("imported")
  val witnessImportReopened = view.changes.exists(c =>
    c.was == "fixed" and c.by == "sweep" and imported(view.sweeps[c.sweep - 1].runner))
  val witnessLeadDismissed = view.leadDismissals.size() > 0
  val witnessLeadAfterHandOver = view.leadDismissals.exists(d => d.session > 11)
  val witnessLeadDismissalReopened = view.leadDismissals.exists(d => view.records.get(d.record).reopenedByUser)
  val witnessDisagreement = live.exists(id =>
    view.records.get(id).credits.keys().exists(s => view.records.get(id).credits.get(s) < severity(view.records.get(id))))
}

module vulnerabilities {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  pure def found(runner: Runner, record: int): Event = Find({ runner: runner, record: record, severity: 2 })
  pure def swept(runner: Runner, gone: int): Event = Finish({ runner: runner, gone: gone })
  pure def fixedBy(runner: Runner): Event = RecordFix({ runner: runner, record: 1 })
  def status(id: int): str = view.records.get(id).status

  /** Record 1, found by an Opus session's Sweep 1, which finished. */
  run recorded = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1))).expect(status(1) == "open")
    .then(publish(swept(OPUS, 0)))

  /** Record 1 Fixed by Sweep 2, and record 2 Open, found only by Sweep 1. */
  run fixedAndOpen = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1))).then(publish(found(OPUS, 2)))
    .then(publish(swept(OPUS, 0)))
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(CODEX))).then(publish(swept(CODEX, 1)))
    .expect(status(1) == "fixed" and view.records.get(1).fixedBy == 2 and status(2) == "open")

  pure val initial = { path: 1, generation: 0 }
  pure val sibling = { path: 2, generation: 0 }

  pure val previous = { id: 1, checkout: initial, review: 1, side: 1, round: 1,
                        open: true, severity: 2, preExisting: true, labelVerified: true, observationsVerified: true,
                        agreed: true }

  run replacementAtTheSamePathDoesNotInheritAnOldBookTest = init.expect(and {
    visibleIn(previous, initial, 0, 0, 0, "settled"),
    not(visibleIn(previous, { ...initial, generation: 1 }, 0, 0, 0, "settled")),
  })

  run laterRoundsCanReadSiblingHistoryNotCurrentWorkTest = init.expect(and {
    visibleIn(previous, sibling, 1, 2, 2, "dispatched"),
    visibleIn(previous, sibling, 1, 2, 3, "dispatched"),
    not(visibleIn({ ...previous, round: 2 }, sibling, 1, 2, 2, "dispatched")),
    not(visibleIn({ ...previous, round: 3 }, sibling, 1, 2, 3, "dispatched")),
    not(visibleIn(previous, sibling, 2, 2, 2, "dispatched")),
  })

  run settledPairsCanReadSharedHistoryTest = init.expect(and {
    not(visibleIn(previous, sibling, 1, 2, 1, "dispatched")),
    visibleIn(previous, sibling, 1, 2, 1, "settled"),
    not(visibleIn(previous, sibling, 0, 2, 1, "settled")),
  })

  run publishedHistoryStaysVisibleBetweenRoundsTest = init.expect(and {
    visibleIn(previous, sibling, 1, 2, 1, "settled"),
    visibleIn(previous, sibling, 1, 2, 2, "betweenRounds"),
    visibleIn(previous, sibling, 1, 2, 2, "dispatched"),
    not(visibleIn({ ...previous, round: 2 }, sibling, 1, 2, 2, "betweenRounds")),
    not(visibleIn(previous, sibling, 0, 2, 2, "betweenRounds")),
  })

  run sharedRecordContributionsPublishTogetherTest = {
    val published = { review: 1, side: 1, round: 1, field: "suggestion", value: 1 }
    val current = { ...published, round: 2, value: 2 }
    val own = { ...current, side: 2, field: "proof", value: 3 }
    val writes = [published, current, { ...current, field: "location" }, { ...current, field: "fingerprint" },
                  { ...current, field: "proof" }, { ...current, field: "commit" }, own]
    val shared = Set(("location", 2), ("fingerprint", 2), ("proof", 2), ("commit", 2))
    init.expect(and {
      readContents(writes, 1, 2, 2, "dispatched") == { suggestion: 1, additions: Set(("proof", 3)) },
      readContents(writes, 1, 1, 2, "dispatched") == { suggestion: 2, additions: shared },
      readContents(writes, 1, 2, 2, "settled") == { suggestion: 2, additions: shared.union(Set(("proof", 3))) },
      readContents(writes, 1, 2, 3, "betweenRounds") == readContents(writes, 1, 2, 2, "settled"),
    })
  }

  run acceptedPairsWriteInTheOpenRoundTest = {
    val written = writeRound(true, 2, "dispatched")
    init.expect(and {
      heldBy(1, 1, written, 1, 2, 2, "dispatched"),
      not(heldBy(1, 1, written, 1, 1, 2, "dispatched")),
      not(heldBy(1, 1, written, 1, 2, 3, "betweenRounds")),
      writeRound(false, 2, "dispatched") == 0,
      writeRound(true, 2, "settled") == 0,
    })
  }

  run aHeldMergeDoesNotChangeTheObservationTargetTest = {
    val written = writeRound(true, 2, "dispatched")
    init.expect(and {
      mergeTarget(2, 2, 1, heldBy(1, 1, written, 1, 2, 2, "dispatched")) == 2,
      mergeTarget(2, 2, 1, heldBy(1, 1, written, 1, 1, 2, "dispatched")) == 1,
      mergeTarget(2, 2, 1, heldBy(1, 1, written, 1, 2, 2, "settled")) == 1,
    })
  }

  run projectedWriteValidationTest = {
    val refound = not(heldBy(1, 1, 2, 1, 2, 2, "dispatched"))
    val published = not(heldBy(1, 1, 2, 1, 2, 2, "settled"))
    init.expect(and {
      openWrite(refound, true) == { accepted: false, applied: false },
      openWrite(published, true) == { accepted: true, applied: true },
    })
  }

  run aHeldConfirmationDoesNotRejectAnOpenWriteTest = {
    val authorOpen = not(showsFixed(false, false))
    val ordinary = openWrite(authorOpen, true)
    val held = openWrite(authorOpen, false)
    val settledOpen = not(showsFixed(true, false))
    init.expect(and {
      held.accepted == ordinary.accepted,
      held.accepted and ordinary.applied,
      not(held.applied),
      openWrite(authorOpen, authorOpen).applied,
      not(openWrite(authorOpen, settledOpen).applied),
    })
  }

  run pairedBudgetChecksTheProjectedLimitEvenWhenStoredFitsTest = init.expect(and {
    pairedBudget(99, 99, 100) == pairedBudget(99, 96, 100),
    pairedBudget(99, 96, 100) == "accepted",
    pairedBudget(100, 100, 100) == pairedBudget(100, 97, 100),
    pairedBudget(100, 97, 100) == "accepted",
    pairedBudget(101, 101, 100) == pairedBudget(101, 98, 100),
    pairedBudget(101, 98, 100) == "too-large",
    pairedBudget(100, 101, 100) == pairedBudget(101, 98, 100),
  })

  run dedupUsesVisibleFingerprintsAndNotHiddenRefindsTest = {
    val refind = { review: 1, side: 1, round: 2, field: "fingerprint", value: 5 }
    val disputed = readContents([refind], 1, 2, 2, "dispatched")
    val published = readContents([refind], 1, 2, 2, "settled")
    init.expect(and {
      not(matchesDraft(disputed, 5, Set(4))),
      matchesDraft(disputed, 4, Set(4)),
      matchesDraft(published, 5, Set()),
    })
  }

  run aHeldMergeChangesStoredConfirmationNotTheAuthorsTest = {
    val visible = not(Set(1).contains(2))
    val stored = not(Set(1).contains(mergeTarget(2, 2, 1, false)))
    init.expect(and {
      finishViews(visible, visible) == { visible: true, stored: true },
      finishViews(visible, stored) == { visible: true, stored: false },
    })
  }

  run publishedObservationsKeepFoundOverMissingAndCollapseAliasesTest = init.expect(and {
    normalizedMissing(Set(1), Set(2, 3), 2, 1) == Set(3),
    normalizedMissing(Set(3), Set(1, 2), 2, 1) == Set(1),
    normalizedMissing(Set(2), Set(1), 2, 1) == Set(),
  })

  run aHiddenConfirmationUpdatesOnlyPublishedHistoryTest = init.expect(and {
    showsFixed(false, true),
    not(showsFixed(false, false)),
  })

  run bothSweepsKeepTheirObservationsButOnlyOneConfirmsTest = recorded
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(CODEX))).then(publish(Start(SONNET)))
    .then(publish(swept(SONNET, 1))).then(publish(swept(CODEX, 1)))
    .expect(and {
      status(1) == "fixed" and view.records.get(1).fixedBy == 3,
      view.sweeps[1].noLongerFound == Set(1),
      view.sweeps[2].noLongerFound == Set(1),
      view.confirmed.size() == 1 and safety,
    })

  run onlyVerifiedAttributionIsReportedWithoutCountingTest = init.expect(and {
    not(blocksLoop(previous, 2)),
    reportedAtExit(previous),
    blocksLoop({ ...previous, labelVerified: false }, 2),
    blocksLoop(afterFind(previous, false, true), 2),
    not(blocksLoop(afterFind(previous, true, true), 2)),
    blocksLoop(afterFind(afterFind(previous, false, true), true, true), 2),
    reportedAtExit({ ...previous, preExisting: false, severity: 1 }),
    not(reportedAtExit({ ...previous, open: false })),
  })

  run aLabelCountsUntilASecondPartyAgreesTest = init.expect({
    val own = { chain: 1, round: 1 }
    pure def counts(finds: Set[LabelFind], lead: bool): bool =
      blocksLoop({ ...previous, agreed: secondParty(1, finds, lead) }, 2)
    and {
      counts(Set(own), false),
      counts(Set(own, { chain: 1, round: 2 }), false),
      counts(Set(own, { chain: 2, round: 2 }), false),
      counts(Set({ chain: 1, round: 0 }, { chain: 2, round: 0 }), false),
      not(counts(Set(own, { chain: 2, round: 1 }), false)),
      not(counts(Set(own), true)),
      // An agreement never stands in for the Daemon's own check of the label.
      blocksLoop({ ...previous, labelVerified: false }, 2),
      // Agreed or not, an Open labelled record is reported.
      reportedAtExit({ ...previous, agreed: false }),
    }
  })

  run countUsesAcceptanceMembershipAcrossRoundsTest = init.expect({
    val accepted = Set(
      { task: 1, loop: 1, round: 1, base: 10, head: 11 },
      { task: 2, loop: 1, round: 2, base: 12, head: 13 },
      { task: 3, loop: 1, round: 2, base: 13, head: 13 },
      { task: 4, loop: 2, round: 1, base: 20, head: 21 },
    )
    and {
      acceptedChanges(accepted, 1, Set()) == Set((10, 11), (12, 13)),
      acceptedChanges(accepted, 1, Set(4)) == Set((10, 11), (12, 13), (20, 21)),
    }
  })

  run legacyObservationsCannotExemptALabelledRecordTest = init.expect(and {
    afterFind(previous, false, false).preExisting,
    blocksLoop(afterFind(previous, false, false), 2),
    blocksLoop(afterFind(afterFind(previous, false, false), true, true), 2),
  })

  run countMustStillReadTheJournalBookTest = init.expect(and {
    currentVulnerabilityCount(2, 2),
    not(currentVulnerabilityCount(2, 3)),
    currentVulnerabilityCount(3, 3),
  })

  run workerSweepsCountAfterAnAttemptEndsAndItsCheckoutIsReplacedTest = init.expect({
    val attempt = { worker: 1, checkout: sibling, started: 1, ended: 3,
                    origin: { constellation: 1, loop: 2, round: 3 } }
    val sweep = { worker: 1, checkout: sibling, started: 4 }
    val origin = workerSweepOrigin(attempt, sweep)
    val replacement = { ...sibling, generation: 1 }
    and {
      origin.round == 3,
      unpairedInLoop(origin, 1, 2),
      not(unpairedInLoop(origin, 2, 2)),
      not(unpairedInLoop(origin, 1, 3)),
      not(unpairedInLoop(workerSweepOrigin(attempt, { ...sweep, checkout: replacement }), 1, 2)),
      not(unpairedInLoop(workerSweepOrigin(attempt, { ...sweep, checkout: initial }), 1, 2)),
      not(unpairedInLoop(workerSweepOrigin(attempt, { ...sweep, started: 0 }), 1, 2)),
    }
  })

  run fixedNeedsAnotherModelOrHarnessTest = recorded
    .then(publish(fixedBy(OPUS))).expect(status(1) == "open")
    .then(publish(Start(OPUS)))
    .then(publish(swept(OPUS, 1)))
    .expect(status(1) == "open" and view.leftOpen == Set("same-harness-and-model") and witnessSameModel)
    .then(publish(Start(SONNET)))
    .then(publish(swept(SONNET, 1)))
    .expect(status(1) == "fixed" and view.records.get(1).fixedBy == 3 and witnessFixed and safety)

  run unknownModelNeverConfirmsOnItsHarnessTest = recorded
    .then(publish(fixedBy(DEFAULTED)))
    .then(publish(Start(OPUS)))
    .then(publish(swept(OPUS, 1)))
    .expect(status(1) == "open" and view.leftOpen == Set("unknown-model") and witnessUnknownModel)
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(DEFAULTED)))
    .then(publish(swept(DEFAULTED, 1))).expect(status(1) == "open")
    .then(publish(Start(CODEX)))
    .then(publish(swept(CODEX, 1)))
    .expect(status(1) == "fixed" and safety)

  /** ENG-1639: neither a worker nor its Subagent confirms the other's fix; an outside session does. */
  run aSubagentNeverConfirmsItsParentsFixTest = recorded
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(HELPER))).then(publish(swept(HELPER, 1)))
    .expect(status(1) == "open" and view.leftOpen == Set("same-chain") and witnessSameChain)
    .then(publish(Start(CODEX))).then(publish(swept(CODEX, 1)))
    .expect(status(1) == "fixed" and safety)

  run aWorkerNeverConfirmsItsSubagentsFixTest = recorded
    .then(publish(fixedBy(HELPER)))
    .then(publish(Start(OPUS))).then(publish(swept(OPUS, 1)))
    .expect(status(1) == "open" and view.leftOpen == Set("same-chain"))
    .then(publish(Start(SONNET))).then(publish(swept(SONNET, 1)))
    .expect(status(1) == "fixed" and safety)

  run noFixStaysOpenTest = recorded
    .then(publish(Start(CODEX)))
    .then(publish(swept(CODEX, 1)))
    .expect(status(1) == "open" and view.last == Done and view.leftOpen == Set("no-fix") and safety)

  run sweepStartedBeforeTheFixCantConfirmTest = recorded
    .then(publish(Start(CODEX)))
    .then(publish(fixedBy(OPUS)))
    .then(publish(swept(CODEX, 1)))
    .expect(status(1) == "open" and view.leftOpen == Set("not-later"))
    .then(publish(Start(SONNET)))
    .then(publish(swept(SONNET, 1)))
    .expect(status(1) == "fixed" and view.records.get(1).fixedBy == 3 and safety)

  run foundAgainTheOldFixNoLongerStandsTest = recorded
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(CODEX)))
    .then(publish(swept(CODEX, 1))).expect(status(1) == "fixed")
    .then(publish(Reopen({ by: "user", record: 1 }))).expect(view.last == Refused and status(1) == "fixed")
    .then(publish(Start(SONNET))).then(publish(found(SONNET, 1)))
    .expect(status(1) == "open" and view.records.get(1).fixedBy == 0 and witnessFoundAgain)
    .then(publish(swept(SONNET, 0)))
    .then(publish(Start(CODEX)))
    .then(publish(swept(CODEX, 1)))
    .expect(status(1) == "open" and safety)

  run sweepStartedBeforeTheFixWasConfirmedLeavesItFixedTest = recorded
    .then(publish(Start(SONNET)))
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(CODEX)))
    .then(publish(swept(CODEX, 1))).expect(status(1) == "fixed" and view.records.get(1).fixedBy == 3)
    .then(publish(found(SONNET, 1)))
    .expect(status(1) == "fixed" and witnessLateFind and view.records.get(1).credits.keys() == Set(1, 2))
    .then(publish(swept(SONNET, 0)))
    .then(publish(Start(SONNET))).then(publish(found(SONNET, 1)))
    .expect(status(1) == "open" and safety)

  run onlyTheUserDismissesTest = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1)))
    .then(publish(Dismiss({ by: "agent", record: 1 }))).expect(view.last == Refused and status(1) == "open")
    .then(publish(Dismiss({ by: "user", record: 1 }))).expect(status(1) == "dismissed")
    .then(publish(Start(CODEX))).then(publish(found(CODEX, 1)))
    .expect(status(1) == "dismissed" and view.records.get(1).credits.keys() == Set(1, 2))
    .then(publish(Reopen({ by: "agent", record: 1 }))).expect(view.last == Refused)
    .then(publish(Reopen({ by: "user", record: 1 }))).expect(status(1) == "open" and safety)

  run findingItContradictsNoLongerFindingItTest = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1)))
    .then(publish(swept(OPUS, 1)))
    .expect(view.last == Refused and running(view, OPUS).length() == 1 and safety)

  run onlyTheUserMergesADismissedOneTest = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1))).then(publish(found(OPUS, 2)))
    .then(publish(Dismiss({ by: "user", record: 1 })))
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 }))).expect(view.last == Refused)
    .then(publish(Merge({ by: "agent", dup: 1, into: 2 })))
    .expect(view.last == Refused and status(1) == "dismissed" and status(2) == "open")
    .then(publish(Merge({ by: "user", dup: 2, into: 1 })))
    .expect(status(1) == "open" and view.records.get(2).mergedInto == 1 and safety)

  run mergeReopensFixedOnlyAfterALaterFindTest = fixedAndOpen
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 }))).expect(view.last == Refused)
    .then(publish(Merge({ by: "user", dup: 1, into: 2 })))
    .expect(view.last == Refused and status(1) == "fixed" and status(2) == "open")
    .then(publish(Start(SONNET))).then(publish(found(SONNET, 2)))
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 })))
    .expect(status(1) == "open" and view.records.get(1).fixedBy == 0 and safety)

  run fixedAndDismissedNeverMergeTest = fixedAndOpen
    .then(publish(Dismiss({ by: "user", record: 2 })))
    .then(publish(Merge({ by: "user", dup: 2, into: 1 }))).expect(view.last == Refused)
    .then(publish(Merge({ by: "user", dup: 1, into: 2 })))
    .expect(view.last == Refused and status(1) == "fixed" and status(2) == "dismissed" and safety)

  run twoFixedRecordsKeepTheLaterSweepTest = fixedAndOpen
    .then(publish(Start(SONNET)))
    .then(publish(RecordFix({ runner: OPUS, record: 2 })))
    .then(publish(Start(CODEX))).then(publish(swept(CODEX, 2)))
    .expect(status(2) == "fixed" and view.records.get(2).fixedBy == 4)
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 })))
    .expect(status(1) == "fixed" and view.records.get(1).fixedBy == 4)
    .then(publish(found(SONNET, 1)))
    .expect(status(1) == "fixed" and view.lateFind and safety)

  run mergeKeepsTheHigherSeverityTest = init
    .then(publish(Start(OPUS)))
    .then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Find({ runner: OPUS, record: 2, severity: 1 })))
    .then(publish(Merge({ by: "agent", dup: 1, into: 2 })))
    .expect(severity(view.records.get(2)) == 2 and view.records.get(2).credits == Map(1 -> 2))
    .then(publish(Find({ runner: OPUS, record: 2, severity: 1 })))
    .expect(severity(view.records.get(2)) == 2 and safety)

  /** A report that no longer finds a fixed record leaves it Open; an agent's Sweep confirms. */
  run importNeverFixesTest = recorded
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(SCANNER))).then(publish(swept(SCANNER, 1)))
    .expect(status(1) == "open" and view.leftOpen.contains("imported"))
    .then(publish(Start(CODEX))).then(publish(swept(CODEX, 1)))
    .expect(status(1) == "fixed" and safety)

  /** A later report that finds a Fixed record reopens it, as any later Sweep's find does. */
  run importReopensFixedTest = recorded
    .then(publish(fixedBy(OPUS)))
    .then(publish(Start(CODEX))).then(publish(swept(CODEX, 1)))
    .then(publish(Start(SCANNER))).then(publish(found(SCANNER, 1)))
    .expect(status(1) == "open" and witnessImportReopened and safety)

  /** Record 1 found by OPUS, which works for Constellation 1; record 2 by CODEX, for Constellation 2. */
  run ownAndTheirs = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1))).then(publish(swept(OPUS, 0)))
    .then(publish(Start(CODEX))).then(publish(found(CODEX, 2))).then(publish(swept(CODEX, 0)))

  /** ADR 0146: each Lead dismisses its own Constellation's record, and not the other's. */
  run leadDismissesItsOwnTest = ownAndTheirs
    .then(publish(LeadDismiss({ session: 10, record: 2 }))).expect(status(2) == "open" and view.last == Refused)
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "dismissed")
    .then(publish(LeadDismiss({ session: 11, record: 2 }))).expect(status(2) == "dismissed" and safety)

  /** ADR 0146: after the user reopens it, only the user dismisses it, even after dismissing it once more. */
  run userReopenIsFinalTest = ownAndTheirs
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .then(publish(Reopen({ by: "user", record: 1 })))
    .expect(status(1) == "open" and witnessLeadDismissalReopened)
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open" and view.last == Refused)
    .then(publish(Dismiss({ by: "user", record: 1 }))).then(publish(Reopen({ by: "user", record: 1 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open")
    .then(publish(Dismiss({ by: "user", record: 1 }))).expect(status(1) == "dismissed" and safety)

  /** V-399: a paused Constellation's Lead holds no seat until Resume. */
  run pausedSeatIsShutTest = ownAndTheirs
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open" and view.last == Refused)
    .then(publish(Resume({ by: "user", constellation: 1 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "dismissed" and safety)

  /** V-413: the Lead can't resume what the user paused, so its seat stays shut; it ends its own pause. */
  run onlyTheUserResumesTheirPauseTest = ownAndTheirs
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(Resume({ by: "agent", constellation: 1 }))).expect(view.last == Refused and view.paused == Set(1))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open" and view.last == Refused)
    .then(publish(Resume({ by: "user", constellation: 1 }))).expect(view.paused == Set())
    .then(publish(Pause({ by: "agent", constellation: 1 })))
    .then(publish(Resume({ by: "agent", constellation: 1 }))).expect(view.paused == Set() and safety)

  run ownerTakesOverLeadPauseTest = init
    .then(publish(Pause({ by: "agent", constellation: 1 })))
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(Resume({ by: "agent", constellation: 1 })))
    .expect(view.last == Refused and view.paused == Set(1) and view.pausedByUser == Set(1) and safety)

  /** V-520: nor can the Lead leave the user's pause by completing; it completes its own. */
  run onlyTheUserClosesTheirPauseTest = ownAndTheirs
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(Close({ by: "agent", constellation: 1 }))).expect(view.last == Refused and view.closed == Set())
    .then(publish(Close({ by: "user", constellation: 1 }))).expect(view.closed == Set(1))
    .then(publish(Pause({ by: "agent", constellation: 2 })))
    .then(publish(Close({ by: "agent", constellation: 2 }))).expect(view.closed == Set(1, 2) and safety)

  /** ADR 0146: a former Lead, and the Lead of a closed Constellation, hold no seat. */
  run seatIsTheDaemonsTest = ownAndTheirs
    .then(publish(HandOver({ constellation: 1, successor: 12 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open")
    .then(publish(Close({ by: "user", constellation: 2 })))
    .then(publish(LeadDismiss({ session: 11, record: 2 }))).expect(status(2) == "open")
    .then(publish(LeadDismiss({ session: 12, record: 1 }))).expect(status(1) == "dismissed" and safety)

  /** ADR 0146 (V-357): a Sweep run by the current or any former Lead never gives authority, even after hand-over. */
  run leadsOwnSweepTest = init
    .then(publish(Start(SONNET))).then(publish(found(SONNET, 1))).then(publish(swept(SONNET, 0)))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open" and view.last == Refused)
    .then(publish(HandOver({ constellation: 1, successor: 12 })))
    .then(publish(LeadDismiss({ session: 12, record: 1 }))).expect(status(1) == "open" and view.last == Refused and safety)

  /** ADR 0146 (V-355): a re-find or a merge never gives a Lead authority over an older record. */
  run leadFirstCreditOnlyTest = ownAndTheirs
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 2))).then(publish(swept(OPUS, 0)))
    .then(publish(LeadDismiss({ session: 10, record: 2 }))).expect(status(2) == "open" and view.last == Refused)
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open" and view.last == Refused and safety)

  // V-406: an unstamped re-find puts Constellation 1's record in Constellation 2's Count Loop;
  // Constellation 1's Lead may not dismiss it until Constellation 2 closes.
  run leadOtherLoopTest = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1)))
    .then(publish(Start(DEFAULTED))).then(publish(found(DEFAULTED, 1)))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "open" and view.last == Refused)
    .then(publish(Close({ by: "user", constellation: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "dismissed" and safety)

  // V-412: Constellation 1's Lead dismisses first; an unstamped re-find then puts the record in
  // Constellation 2's Count Loop, as a Loop declared later over the checkout does. That Loop lists it.
  run leadDismissalReachesLaterLoopTest = init
    .then(publish(Start(OPUS))).then(publish(found(OPUS, 1)))
    .then(publish(LeadDismiss({ session: 10, record: 1 }))).expect(status(1) == "dismissed")
    .then(publish(Start(DEFAULTED))).then(publish(found(DEFAULTED, 1)))
    .expect(and {
      status(1) == "dismissed",
      countingLoops(view, view.records.get(1)) == Set(1, 2),
      loopLists(view, 2, 1), loopLists(view, 1, 1),
      safety,
    })
}

/** The fixer's own Harness and Model confirms its fix. */
module vulnerabilities_same_runner_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=true, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run confirmsItsOwnFixTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(RecordFix({ runner: OPUS, record: 1 })))
    .then(publish(Start(OPUS)))
    .then(publish(Finish({ runner: OPUS, gone: 1 })))
    .expect(view.records.get(1).status == "fixed" and not(safety))
}

module vulnerabilities_same_chain_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=true, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run aSubagentConfirmsItsParentsFixTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(RecordFix({ runner: OPUS, record: 1 })))
    .then(publish(Start(HELPER)))
    .then(publish(Finish({ runner: HELPER, gone: 1 })))
    .expect(view.records.get(1).status == "fixed" and not(safety))
}

/** V-413, V-520: a Lead resumes or closes its Constellation while the user has it paused. */
module vulnerabilities_lead_resumes_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=true,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run aLeadResumesTheUsersPauseTest = init
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(Resume({ by: "agent", constellation: 1 })))
    .expect(view.paused == Set() and not(userPauseHolds) and not(safety))

  run aLeadClosesTheUsersPauseTest = init
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(Close({ by: "agent", constellation: 1 })))
    .expect(view.closed == Set(1) and not(userPauseHolds) and not(safety))
}

/** No longer finding it is enough: Fixed with no fix recorded. */
module vulnerabilities_no_fix_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=true, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run fixedWithoutAFixTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(Start(CODEX)))
    .then(publish(Finish({ runner: CODEX, gone: 1 })))
    .expect(view.records.get(1).status == "fixed" and not(safety))
}

/** An agent dismisses. */
module vulnerabilities_agent_dismisses_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=true, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run agentDismissesTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Dismiss({ by: "agent", record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(safety))
}

/** A Sweep that finds a Dismissed one overrules the user. */
module vulnerabilities_find_reopens_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=true,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run findOverrulesTheUserTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Dismiss({ by: "user", record: 1 })))
    .then(publish(Start(CODEX))).then(publish(Find({ runner: CODEX, record: 1, severity: 2 })))
    .expect(view.records.get(1).status == "open" and not(safety))
}

/** Review finding 1: a fix on an unknown Model is confirmed by a known Model of its Harness. */
module vulnerabilities_unknown_model_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=true, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run unknownModelConfirmsTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(RecordFix({ runner: DEFAULTED, record: 1 })))
    .then(publish(Start(OPUS)))
    .then(publish(Finish({ runner: OPUS, gone: 1 })))
    .expect(view.records.get(1).status == "fixed" and not(safety))
}

/** Review finding 2: an agent's merge reopens a Dismissed record. */
module vulnerabilities_merge_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=true, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run mergeUndoesTheDismissalTest = init
    .then(publish(Start(OPUS)))
    .then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Find({ runner: OPUS, record: 2, severity: 2 })))
    .then(publish(Dismiss({ by: "user", record: 1 })))
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 })))
    .expect(view.records.get(1).status == "open" and not(safety))
}

/** Review finding 3: merging a Sweep's two records keeps the kept one's lower Severity. */
module vulnerabilities_last_credit_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=true, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run mergeLowersTheSeverityTest = init
    .then(publish(Start(OPUS)))
    .then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Find({ runner: OPUS, record: 2, severity: 1 })))
    .then(publish(Merge({ by: "agent", dup: 1, into: 2 })))
    .expect(severity(view.records.get(2)) == 1 and not(safety))
}

/** Review finding 4: a Sweep that started before the fix was confirmed reopens it. */
module vulnerabilities_any_find_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=true,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run earlierSweepReopensTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(Start(SONNET)))
    .then(publish(RecordFix({ runner: OPUS, record: 1 })))
    .then(publish(Start(CODEX)))
    .then(publish(Finish({ runner: CODEX, gone: 1 })))
    .then(publish(Find({ runner: SONNET, record: 1, severity: 2 })))
    .expect(view.records.get(1).status == "open" and not(safety))
}

/** Two Fixed records merged keep the earlier Sweep, so a Sweep in between reopens the result. */
module vulnerabilities_merge_sweep_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=true, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run sweepInBetweenReopensTest = init
    .then(publish(Start(OPUS)))
    .then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Find({ runner: OPUS, record: 2, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(RecordFix({ runner: OPUS, record: 1 })))
    .then(publish(Start(CODEX))).then(publish(Finish({ runner: CODEX, gone: 1 })))
    .then(publish(Start(SONNET)))
    .then(publish(RecordFix({ runner: OPUS, record: 2 })))
    .then(publish(Start(CODEX))).then(publish(Finish({ runner: CODEX, gone: 2 })))
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 })))
    .then(publish(Find({ runner: SONNET, record: 1, severity: 2 })))
    .expect(view.records.get(1).status == "open" and not(safety))
}

/** ENG-1087: an imported report confirms a fix, since a scanner is no fix's Harness. */
module vulnerabilities_import_confirms_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=true, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run importConfirmsTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(RecordFix({ runner: OPUS, record: 1 })))
    .then(publish(Start(SCANNER)))
    .then(publish(Finish({ runner: SCANNER, gone: 1 })))
    .expect(view.records.get(1).status == "fixed" and not(safety))
}

/** ADR 0146 (ENG-1623): the Lead's scope check is dropped, so it dismisses another Constellation's record. */
module vulnerabilities_lead_scope_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=true, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  // Constellation 2 closed, so its Count Loop no longer counts the record (V-406).
  run leadDismissesTheirsTest = init
    .then(publish(Start(CODEX))).then(publish(Find({ runner: CODEX, record: 2, severity: 2 })))
    .then(publish(Close({ by: "user", constellation: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 2 })))
    .expect(view.records.get(2).status == "dismissed" and not(leadOnlyOwnRecords) and not(safety))
}

/** ADR 0146 (ENG-1623): the reopened check is dropped, so a Lead overrules the user's reopen. */
module vulnerabilities_lead_reopen_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=true, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run leadOverrulesTheUserTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .then(publish(Reopen({ by: "user", record: 1 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(userReopenIsFinal) and not(safety))
}

/** ADR 0146 (ENG-1623): a session that ever held the seat keeps its authority after handing over. */
module vulnerabilities_former_lead_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=true, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run formerLeadDismissesTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(HandOver({ constellation: 1, successor: 12 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadIsSeated) and not(safety))

  run pausedLeadDismissesTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Finish({ runner: OPUS, gone: 0 })))
    .then(publish(Pause({ by: "user", constellation: 1 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadIsSeated) and not(safety))
}

/** ADR 0146 (ENG-1623): a Sweep the Lead ran itself gives it authority over what it found. */
module vulnerabilities_lead_own_sweep_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=true,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run leadDismissesItsOwnFindTest = init
    .then(publish(Start(SONNET))).then(publish(Find({ runner: SONNET, record: 1, severity: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadNotByItsOwnSweeps) and not(safety))
}

/** ADR 0146 (V-355): any credit (a later re-find or merge) gives the Lead authority over an older record. */
module vulnerabilities_lead_any_credit_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=true, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  // Constellation 2 closed, so its Count Loop no longer counts the record (V-406).
  run leadDismissesRefoundRecordTest = init
    .then(publish(Start(CODEX))).then(publish(Find({ runner: CODEX, record: 2, severity: 2 })))
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 2, severity: 2 })))
    .then(publish(Close({ by: "user", constellation: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 2 })))
    .expect(view.records.get(2).status == "dismissed" and not(leadOnlyOwnRecords) and not(safety))

  // Constellation 2 closed, so its Count Loop no longer counts the record (V-406).
  run leadDismissesMergedRecordTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Start(CODEX))).then(publish(Find({ runner: CODEX, record: 2, severity: 2 })))
    .then(publish(Merge({ by: "agent", dup: 2, into: 1 })))
    .then(publish(Close({ by: "user", constellation: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadOnlyOwnRecords) and not(safety))
}

/** ADR 0146 (V-357): a former Lead's Sweep counts for its successor after hand-over. */
module vulnerabilities_lead_former_sweep_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=true, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  run successorDismissesFormerLeadsFindTest = init
    .then(publish(Start(SONNET))).then(publish(Find({ runner: SONNET, record: 1, severity: 2 })))
    .then(publish(HandOver({ constellation: 1, successor: 12 })))
    .then(publish(LeadDismiss({ session: 12, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadNotByItsOwnSweeps) and not(safety))
}

/** ADR 0146 (V-406): a Lead dismisses a record another open Constellation's Count Loop counts. */
module vulnerabilities_lead_other_loop_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=true, BUG_LOOP_LISTS_OWN_ONLY=false
  ).*

  // Constellation 1 found it; an unstamped Workspace-directory Sweep found it again, so
  // Constellation 2's Count Loop counts it too, and drops when Constellation 1's Lead dismisses it.
  run leadDismissesAnotherLoopsRecordTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(Start(DEFAULTED))).then(publish(Find({ runner: DEFAULTED, record: 1, severity: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadDismissalListedByEveryLoop) and not(safety))
}

/** ADR 0146 (V-412): a Loop lists only its own Constellation's Lead dismissals, not every one its library holds. */
module vulnerabilities_loop_own_only_mutant {
  import vulnerabilities_model(
    BUG_SAME_RUNNER_CONFIRMS=false, BUG_NO_FIX_NEEDED=false, BUG_AGENT_DISMISSES=false, BUG_FIND_REOPENS_DISMISSED=false,
    BUG_UNKNOWN_MODEL_CONFIRMS=false, BUG_MERGE_SKIPS_RULES=false, BUG_LAST_CREDIT_WINS=false, BUG_ANY_FIND_REOPENS=false,
    BUG_MERGE_KEEPS_ITS_SWEEP=false, BUG_IMPORT_CONFIRMS=false, BUG_SAME_CHAIN_CONFIRMS=false, BUG_LEAD_RESUMES=false,
    BUG_LEAD_ANY_CONSTELLATION=false, BUG_LEAD_AFTER_REOPEN=false, BUG_FORMER_LEAD=false, BUG_LEAD_OWN_SWEEP=false,
    BUG_LEAD_ANY_CREDIT=false, BUG_LEAD_FORMER_SWEEP=false, BUG_LEAD_OTHER_LOOP=false, BUG_LOOP_LISTS_OWN_ONLY=true
  ).*

  // Constellation 1's Lead dismisses first; Constellation 2's Count Loop takes the record in
  // afterwards and reads it as dismissed, but lists no Lead dismissal.
  run laterLoopListsNothingTest = init
    .then(publish(Start(OPUS))).then(publish(Find({ runner: OPUS, record: 1, severity: 2 })))
    .then(publish(LeadDismiss({ session: 10, record: 1 })))
    .then(publish(Start(DEFAULTED))).then(publish(Find({ runner: DEFAULTED, record: 1, severity: 2 })))
    .expect(view.records.get(1).status == "dismissed" and not(leadDismissalListedByEveryLoop) and not(safety))
}
