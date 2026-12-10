// ADR 0143: report receipts and Turn delivery; prose and Harness transport are abstracted away.
module subagent_reports {
  type Report = { id: int, size: int }
  type View = {
    parent: str,
    foreground: Set[int],
    finished: Set[int],
    pending: List[Report],
    taken: Set[int],
    batches: List[List[Report]],
    liveDelivery: bool,
  }
  var v: View

  pure val REPORT_CAP = 16000
  pure val BATCH_CAP = 32000
  pure val MAX_BATCH = 32
  pure val IDS = Set(1, 2, 3, 4)
  pure val empty: View = {
    parent: "working", foreground: Set(1, 2), finished: Set(), pending: [],
    taken: Set(), batches: [], liveDelivery: false,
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
  action boundary = all { v.parent == "working", v' = { ...v, parent: "ready", foreground: Set() } }
  action userTurn = all { v.parent == "ready", v' = { ...v, parent: "working" } }
  action handoff = all { v.foreground != Set(), v' = { ...v, foreground: Set() } }
  action takeForeground(id: int): bool = all {
    v.parent == "working", v.foreground.contains(id), ids(v.pending).contains(id),
    v' = { ...v, foreground: v.foreground.exclude(Set(id)), taken: v.taken.union(Set(id)),
      pending: v.pending.select(r => r.id != id) },
  }
  action deliver = all {
    v.parent == "ready", v.pending.length() > 0,
    val batch = prefix(v.pending)
    v' = { ...v, parent: "working", batches: v.batches.append(batch),
      pending: v.pending.slice(batch.length(), v.pending.length()), liveDelivery: v.parent != "ready" },
  }
  action restart = v' = { ...v, parent: "held", foreground: Set() }
  action resume = all { v.parent == "held", v' = { ...v, parent: "ready" } }
  action step = {
    nondet id = IDS.oneOf()
    nondet textLength = Set(2, 14000, 18000).oneOf()
    any { complete(id, textLength), takeForeground(id), boundary, userTurn, handoff, deliver, restart, resume }
  }

  val delivered = v.batches.foldl([], (acc, batch) => acc.concat(batch))
  val safety = and {
    not(v.liveDelivery),
    v.batches.indices().forall(i => v.batches[i].length() > 0 and fits(v.batches[i])),
    delivered.length() == ids(delivered).size(),
    ids(v.pending).intersect(ids(delivered).union(v.taken)) == Set(),
    ids(delivered).intersect(v.taken) == Set(),
    v.finished == ids(v.pending).union(ids(delivered)).union(v.taken),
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
    .then(complete(1, 100)).then(takeForeground(1)).then(handoff).then(complete(2, 50))
    .then(restart).then(resume).then(deliver)
    .expect(ids(v.batches[0]) == Set(2) and v.taken == Set(1) and safety)
}
