// ADR 0143: report reservations, journaled Turns, and durable Harness confirmation.
module subagent_reports {
  type Report = { id: int, size: int }
  type View = {
    parent: str,
    foreground: Set[int],
    finished: Set[int],
    pending: List[Report],
    provisional: Set[int],
    taken: Set[int],
    batches: List[List[Report]],
    activeBatch: int,
    confirmedBatches: Set[int],
    resumePrompt: str,
  }
  var v: View

  pure val REPORT_CAP = 16000
  pure val BATCH_CAP = 32000
  pure val MAX_BATCH = 32
  pure val IDS = Set(1, 2, 3, 4)
  pure val empty: View = {
    parent: "working", foreground: Set(1, 2), finished: Set(), pending: [],
    provisional: Set(), taken: Set(), batches: [], activeBatch: -1,
    confirmedBatches: Set(), resumePrompt: "none",
  }
  pure def ids(reports: List[Report]): Set[int] = reports.indices().map(i => reports[i].id)
  pure def chars(reports: List[Report]): int = reports.foldl(0, (n, r) => n + r.size + if (n == 0) 0 else 2)
  pure def fits(reports: List[Report]): bool = reports.length() <= MAX_BATCH and chars(reports) <= BATCH_CAP
  pure def prefix(queue: List[Report]): List[Report] = queue.foldl([], (batch, r) =>
    if (queue[batch.length()].id == r.id and fits(batch.append(r))) batch.append(r) else batch)

  action init = v' = empty
  action complete(id: int, textLength: int): bool = all {
    not(v.finished.contains(id)),
    v' = { ...v, finished: v.finished.union(Set(id)), pending: v.pending.append({
      id: id, size: if (textLength > REPORT_CAP) REPORT_CAP else textLength,
    }) },
  }
  action boundary = all {
    v.parent == "working",
    v' = { ...v, parent: "ready", foreground: Set(), provisional: Set(),
      activeBatch: -1, resumePrompt: "none" },
  }
  action userTurn = all { v.parent == "ready", v' = { ...v, parent: "working" } }
  action handoff = all { v.foreground != Set(), v' = { ...v, foreground: Set() } }
  action takeForeground(id: int): bool = all {
    v.parent == "working", v.foreground.contains(id), ids(v.pending).contains(id),
    v' = { ...v, foreground: v.foreground.exclude(Set(id)), provisional: v.provisional.union(Set(id)) },
  }
  // The runtime invokes this after the exact digest matches a direct result or its gateway frame.
  action confirmForeground = all {
    v.provisional != Set(),
    v' = { ...v, taken: v.taken.union(v.provisional), provisional: Set(),
      pending: v.pending.select(r => not(v.provisional.contains(r.id))) },
  }
  action deliver = all {
    v.parent == "ready", v.pending.length() > 0,
    val batch = prefix(v.pending)
    v' = { ...v, parent: "working", batches: v.batches.append(batch), activeBatch: v.batches.length(),
      pending: v.pending.slice(batch.length(), v.pending.length()) },
  }
  action confirmBackground = all {
    v.parent == "working", v.activeBatch != -1,
    v' = { ...v, confirmedBatches: v.confirmedBatches.union(Set(v.activeBatch)) },
  }
  action restart = v' = { ...v, parent: "held", foreground: Set(), provisional: Set(), resumePrompt: "none" }
  action resume = all {
    v.parent == "held",
    v' = if (v.activeBatch == -1) { ...v, parent: "ready" }
      else { ...v, parent: "working", resumePrompt:
        if (v.confirmedBatches.contains(v.activeBatch)) "generic" else "saved" },
  }
  action step = {
    nondet id = IDS.oneOf()
    nondet textLength = Set(2, 14000, 18000).oneOf()
    any { complete(id, textLength), takeForeground(id), confirmForeground, boundary, userTurn,
      handoff, deliver, confirmBackground, restart, resume }
  }

  val journaled = v.batches.foldl([], (acc, batch) => acc.concat(batch))
  val safety = and {
    v.batches.indices().forall(i => v.batches[i].length() > 0 and fits(v.batches[i])),
    journaled.length() == ids(journaled).size(),
    ids(v.pending).intersect(ids(journaled).union(v.taken)) == Set(),
    ids(journaled).intersect(v.taken) == Set(),
    v.finished == ids(v.pending).union(ids(journaled)).union(v.taken),
    v.provisional.subseteq(ids(v.pending)),
    v.parent != "working" implies v.provisional == Set(),
    v.confirmedBatches.subseteq(v.batches.indices()),
    v.resumePrompt == "generic" implies v.confirmedBatches.contains(v.activeBatch),
    v.pending.indices().forall(i => v.pending[i].size <= REPORT_CAP),
  }

  run batchWaitsAndKeepsTheOldestPrefixTest = init
    .then(complete(3, 18000)).then(complete(4, 16000)).then(complete(1, 5))
    .expect(v.batches == [] and v.parent == "working")
    .then(boundary).then(deliver)
    .expect(v.batches == [[{id: 3, size: 16000}]] and ids(v.pending) == Set(4, 1) and safety)
    .then(boundary).then(deliver)
    .expect(ids(v.batches[1]) == Set(4, 1) and safety)

  run foregroundAndHandoffDoNotDoubleDeliverTest = init
    .then(complete(1, 100)).then(takeForeground(1)).then(handoff).then(confirmForeground)
    .then(complete(2, 50)).then(restart).then(resume).then(deliver)
    .expect(ids(v.batches[0]) == Set(2) and v.taken == Set(1) and safety)

  run cancelledForegroundReturnsAtBoundaryTest = init
    .then(complete(1, 100)).then(takeForeground(1)).then(boundary).then(deliver)
    .expect(ids(v.batches[0]) == Set(1) and v.taken == Set() and safety)

  run lostForegroundSurvivesRestartTest = init
    .then(complete(1, 100)).then(takeForeground(1)).then(restart).then(resume).then(deliver)
    .expect(ids(v.batches[0]) == Set(1) and v.taken == Set() and safety)

  run journaledReportReplaysUntilConfirmedTest = init
    .then(complete(3, 100)).then(boundary).then(deliver).then(restart).then(resume)
    .expect(v.activeBatch == 0 and v.resumePrompt == "saved" and v.batches.length() == 1 and safety)
    .then(confirmBackground).then(restart).then(resume)
    .expect(v.activeBatch == 0 and v.resumePrompt == "generic" and v.batches.length() == 1 and safety)
}
