/** Source decisions and per-request grants; audit counters are independent of admission guards. */
module data_approvals_model {
  const BUG_DEFAULT_GRANT: bool
  const BUG_REUSE_ONCE: bool
  const BUG_SESSION_CARDS: bool
  const BUG_TEAMMATE_HOST: bool
  const BUG_REVOKE_UNLOGGED: bool
  const BUG_EARLIER_REVOKES_LOST: bool
  type Waiter = (int, str)
  /** What the event log folds to: a rebuilt projection has exactly this. */
  /** `owner` audits what the owner last decided, apart from both the projection and the log. */
  type Rules = { exact: Set[str], servers: Set[str], denied: Set[str] }
  type DataState = {
    turns: Set[int], local: Set[str], writes: Set[str], exact: Set[str], servers: Set[str],
    denied: Set[str], defaults: Set[str], pending: Set[Waiter], cards: Set[Waiter],
    once: Set[Waiter], credits: Waiter -> int, unauthorizedReads: int, reads: int,
    log: Rules, owner: Rules, strays: int,
    /** This Daemon logs revokes; false while an older one runs, which kept them in data.sqlite. */
    logsRevokes: bool
  }
  pure val targets = Set("s1/d1/u1", "s1/d2/u1", "s1/d1/u2", "s2/d1/u1")
  pure val sessions = Set(1, 2)
  pure val waiters = tuples(sessions, targets)
  pure def server(t: str): str = if (t == "s2/d1/u1") "s2/u1" else if (t == "s1/d1/u2") "s1/u2" else "s1/u1"
  var data: DataState
  def remembered(t: str): bool = data.exact.contains(t) or data.servers.contains(server(t))
  def policy(t: str): bool = not(data.denied.contains(t)) and (data.local.contains(t) or remembered(t))
  def admitted(s: int,t: str): bool = policy(t) or data.once.contains((s,t)) or data.defaults.contains(t)
  action init = data' = {
    turns: sessions, local: Set(), writes: Set(), exact: Set(), servers: Set(), denied: Set(),
    defaults: Set(), pending: Set(), cards: Set(), once: Set(), credits: waiters.mapBy(_ => 0),
    unauthorizedReads: 0, reads: 0,
    log: { exact: Set(), servers: Set(), denied: Set() },
    owner: { exact: Set(), servers: Set(), denied: Set() }, strays: 0,
    logsRevokes: false
  }
  action locality(t: str, local: bool): bool = data' = { ...data,
    local: if (local) data.local.union(Set(t)) else data.local.exclude(Set(t)) }
  action changeWrites(t: str): bool = data' = { ...data, writes: data.writes.union(Set(t)),
    defaults: if (BUG_DEFAULT_GRANT and data.local.contains(t)) data.defaults.union(Set(t)) else data.defaults }
  action request(s: int,t: str): bool = all {
    data.turns.contains(s), not(admitted(s,t)), not(data.denied.contains(t)),
    data' = { ...data, pending: data.pending.union(Set((s,t))),
      cards: if (BUG_SESSION_CARDS or not(data.cards.exists(w => w._2 == t))) data.cards.union(Set((s,t))) else data.cards }
  }
  pure def allowed(rules: Rules, t: str, wholeServer: bool, remember: bool): Rules = {
    exact: if (remember and not(wholeServer)) rules.exact.union(Set(t)) else rules.exact,
    servers: if (remember and wholeServer) rules.servers.union(Set(server(t))) else rules.servers,
    denied: rules.denied.exclude(Set(t))
  }
  pure def forgotten(rules: Rules, t: str): Rules = {
    exact: rules.exact.exclude(Set(t)), servers: rules.servers.exclude(Set(server(t))),
    denied: rules.denied.exclude(Set(t))
  }
  action allow(t: str, wholeServer: bool, remember: bool): bool = all {
    data.cards.exists(w => w._2 == t),
    data' = { ...data,
      pending: data.pending.filter(w => w._2 != t), cards: data.cards.filter(w => w._2 != t),
      exact: if (remember and not(wholeServer)) data.exact.union(Set(t)) else data.exact,
      servers: if (remember and wholeServer) data.servers.union(Set(server(t))) else data.servers,
      once: if (remember) data.once else data.once.union(data.pending.filter(w => w._2 == t)),
      credits: waiters.mapBy(w => if (not(remember) and data.pending.contains(w) and w._2 == t) 1 else data.credits.get(w)),
      denied: data.denied.exclude(Set(t)), owner: allowed(data.owner,t,wholeServer,remember),
      log: allowed(data.log,t,wholeServer,remember) }
  }
  /** A Teammate answers on the card's session: only its waiter is allowed, the others ask again. */
  action teammateAllow(t: str): bool = all {
    data.cards.exists(w => w._2 == t),
    val granted = data.pending.filter(w => w._2 == t and (BUG_TEAMMATE_HOST or data.cards.contains(w)))
    data' = { ...data,
      pending: data.pending.filter(w => w._2 != t), cards: data.cards.filter(w => w._2 != t),
      once: data.once.union(granted), strays: data.strays + granted.exclude(data.cards).size(),
      credits: waiters.mapBy(w => if (granted.contains(w)) 1 else data.credits.get(w)) }
  }
  action teammateDeny(t: str): bool = all {
    data.cards.exists(w => w._2 == t),
    val denied = if (BUG_TEAMMATE_HOST) Set(t) else Set()
    data' = { ...data,
      pending: data.pending.filter(w => w._2 != t), cards: data.cards.filter(w => w._2 != t),
      denied: data.denied.union(denied), log: { ...data.log, denied: data.log.denied.union(denied) } }
  }
  action deny(t: str): bool = all {
    data.cards.exists(w => w._2 == t),
    data' = { ...data, pending: data.pending.filter(w => w._2 != t), cards: data.cards.filter(w => w._2 != t),
      denied: data.denied.union(Set(t)), once: data.once.filter(w => w._2 != t),
      owner: { ...data.owner, denied: data.owner.denied.union(Set(t)) },
      log: { ...data.log, denied: data.log.denied.union(Set(t)) } }
  }
  action revoke(t: str): bool = data' = { ...data, exact: data.exact.exclude(Set(t)),
    servers: data.servers.exclude(Set(server(t))), denied: data.denied.exclude(Set(t)),
    defaults: data.defaults.exclude(Set(t)), once: data.once.filter(w => server(w._2) != server(t)),
    owner: forgotten(data.owner,t),
    pending: data.pending.filter(w => server(w._2) != server(t)),
    cards: data.cards.filter(w => server(w._2) != server(t)),
    log: if (BUG_REVOKE_UNLOGGED or not(data.logsRevokes)) data.log else forgotten(data.log,t) }
  /** The first start that logs revokes: each rule the log still holds and data.sqlite dropped ends there. */
  action upgrade = all {
    not(data.logsRevokes),
    data' = { ...data, logsRevokes: true,
      log: if (BUG_EARLIER_REVOKES_LOST) data.log else {
        exact: data.log.exact.intersect(data.exact), servers: data.log.servers.intersect(data.servers),
        denied: data.log.denied.intersect(data.denied) } }
  }
  /** data.sqlite is lost: the rules come back from the event log. An older Daemon's loss stays open. */
  action rebuild = all {
    data.logsRevokes,
    data' = { ...data, exact: data.log.exact, servers: data.log.servers, denied: data.log.denied }
  }
  action read(s: int,t: str): bool = all {
    data.turns.contains(s), admitted(s,t),
    data' = { ...data, reads: data.reads + 1,
      unauthorizedReads: data.unauthorizedReads + (if (policy(t) or data.credits.get((s,t)) > 0) 0 else 1),
      once: if (BUG_REUSE_ONCE or policy(t)) data.once else data.once.exclude(Set((s,t))),
      credits: if (policy(t)) data.credits else data.credits.set((s,t),data.credits.get((s,t))-1) }
  }
  action endTurn(s: int): bool = {
    val withdrawn = data.cards.filter(w => w._1 == s).map(w => w._2)
    data' = { ...data, turns: data.turns.exclude(Set(s)),
      pending: data.pending.filter(w => w._1 != s and not(withdrawn.contains(w._2))),
      cards: data.cards.filter(w => w._1 != s), once: data.once.filter(w => w._1 != s),
      credits: waiters.mapBy(w => if (w._1 == s) 0 else data.credits.get(w)) }
  }
  action continueTurn(s: int): bool = data' = { ...data, turns: data.turns.union(Set(s)) }
  action waitExpired = data' = data
  action step = {
    nondet t = targets.oneOf()
    nondet s = sessions.oneOf()
    any { locality(t,true), locality(t,false), changeWrites(t), request(s,t), allow(t,false,true),
      allow(t,true,true), allow(t,false,false), deny(t), teammateAllow(t), teammateDeny(t), revoke(t), upgrade, rebuild, read(s,t), endTurn(s), continueTurn(s), waitExpired }
  }
  val safety = all {
    data.unauthorizedReads == 0,
    waiters.forall(w => data.credits.get(w) >= 0),
    targets.forall(t => data.cards.filter(w => w._2 == t).size() <= 1),
    data.pending.forall(w => data.turns.contains(w._1) and data.cards.exists(c => c._2 == w._2)),
    data.once.forall(w => data.turns.contains(w._1)),
    data.strays == 0,
    data.owner == { exact: data.exact, servers: data.servers, denied: data.denied }
  }
}
