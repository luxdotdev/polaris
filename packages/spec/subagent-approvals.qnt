// ADR 0143: project each owned Approval into two conversations without creating a second request.
module subagent_approvals {
  type ApprovalKey = (str, str)
  type Approval = { outcome: str, answeredBy: str }
  var approvals: ApprovalKey -> Approval
  var decisions: List[ApprovalKey]

  pure val OWNERS = Set("child", "sibling")
  pure val REQUEST_IDS = Set("request", "other")
  pure def approvalKey(owner: str, requestId: str): ApprovalKey = (owner, requestId)

  action init = all {
    approvals' = Map(),
    decisions' = [],
  }

  action request(owner: str, requestId: str): bool = {
    val key = approvalKey(owner, requestId)
    all {
      approvals' = if (approvals.keys().contains(key)) approvals
        else approvals.put(key, { outcome: "pending", answeredBy: "" }),
      decisions' = decisions,
    }
  }

  def pending(key: ApprovalKey): bool =
    if (approvals.keys().contains(key)) approvals.get(key).outcome == "pending" else false

  action attempt(actor: str, target: str, requestId: str): bool = {
    val key = approvalKey(target, requestId)
    if (actor == "user" and pending(key)) all {
      approvals' = approvals.set(key, { outcome: "resolved", answeredBy: actor }),
      decisions' = decisions.append(key),
    } else all {
      approvals' = approvals,
      decisions' = decisions,
    }
  }

  action withdraw(owner: str, requestId: str): bool = {
    val key = approvalKey(owner, requestId)
    all {
      pending(key),
      approvals' = approvals.set(key, { outcome: "withdrawn", answeredBy: "" }),
      decisions' = decisions,
    }
  }

  def cards(view: str, ownsFeed: bool): Set[ApprovalKey] =
    approvals.keys().filter(key => pending(key) and (view == key._1 or (view == "parent" and ownsFeed)))

  val decided = decisions.indices().map(i => decisions[i])
  val safety = all {
    approvals.keys().forall(key => OWNERS.contains(key._1) and REQUEST_IDS.contains(key._2)),
    decided.size() == decisions.length(),
    decided == approvals.keys().filter(key => approvals.get(key).outcome == "resolved"),
    decided.forall(key => approvals.get(key).answeredBy == "user"),
    cards("parent", true) == cards("child", true).union(cards("sibling", true)),
    cards("parent", false) == Set(),
  }

  action step = {
    nondet owner = OWNERS.oneOf()
    nondet id = REQUEST_IDS.oneOf()
    any {
      request(owner, id),
      withdraw(owner, id),
      attempt("user", owner, id),
      attempt("user", "parent", id),
      attempt("parent-agent", owner, id),
    }
  }

  run resolveOnceTest = init.then(request("child", "request"))
    .expect(cards("parent", true) == Set(("child", "request")) and safety)
    .then(attempt("parent-agent", "child", "request")).then(attempt("user", "parent", "request"))
    .expect(pending(("child", "request")) and decisions == [] and safety)
    .then(attempt("user", "child", "request")).then(attempt("user", "child", "request"))
    .expect(cards("parent", true) == Set() and decisions == [("child", "request")] and safety)

  run withdrawTest = init.then(request("child", "request")).then(withdraw("child", "request"))
    .then(attempt("user", "child", "request"))
    .expect(cards("parent", true) == Set() and decisions == [] and safety)

  run sameRequestIdInTwoOwnersTest = init.then(request("child", "request"))
    .then(request("sibling", "request"))
    .expect(all {
      cards("parent", true) == Set(("child", "request"), ("sibling", "request")),
      cards("child", true) == Set(("child", "request")),
      cards("sibling", true) == Set(("sibling", "request")),
      safety,
    })
    .then(attempt("user", "sibling", "request"))
    .expect(cards("parent", true) == Set(("child", "request")) and decisions == [("sibling", "request")] and safety)
    .then(attempt("user", "child", "request"))
    .expect(cards("parent", true) == Set() and decisions == [("sibling", "request"), ("child", "request")] and safety)

  run differentRequestIdsInOneOwnerTest = init.then(request("child", "request")).then(request("child", "other"))
    .then(withdraw("child", "request"))
    .expect(cards("parent", true) == Set(("child", "other")) and decisions == [] and safety)
}
