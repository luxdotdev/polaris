// ADR 0143: project one owned approval into two conversations without creating a second request.
module subagent_approvals {
  type Approval = { owner: str, outcome: str, answeredBy: str }
  var approval: Approval
  var decisions: int

  action init = all {
    approval' = { owner: "child", outcome: "absent", answeredBy: "" },
    decisions' = 0,
  }

  action request = all {
    approval.outcome == "absent",
    approval' = { ...approval, outcome: "pending" },
    decisions' = decisions,
  }

  pure def mayAnswer(a: Approval, actor: str, target: str): bool =
    a.outcome == "pending" and actor == "user" and target == a.owner

  action attempt(actor: str, target: str): bool =
    if (mayAnswer(approval, actor, target)) all {
      approval' = { ...approval, outcome: "resolved", answeredBy: actor },
      decisions' = decisions + 1,
    } else all {
      approval' = approval,
      decisions' = decisions,
    }

  action withdraw = all {
    approval.outcome == "pending",
    approval' = { ...approval, outcome: "withdrawn" },
    decisions' = decisions,
  }

  pure def cards(a: Approval, view: str, ownsFeed: bool): Set[str] =
    if (a.outcome == "pending" and (view == a.owner or (view == "parent" and ownsFeed)))
      Set(a.owner)
    else Set()

  val safety = all {
    approval.owner == "child",
    decisions <= 1,
    approval.outcome == "resolved" implies approval.answeredBy == "user",
    cards(approval, "parent", true) == cards(approval, "child", true),
    cards(approval, "parent", false) == Set(),
  }

  action step = any {
    request,
    withdraw,
    attempt("user", "child"),
    attempt("user", "parent"),
    attempt("parent-agent", "child"),
  }

  run resolveOnceTest = init.then(request)
    .expect(cards(approval, "parent", true) == Set("child") and safety)
    .then(attempt("parent-agent", "child")).then(attempt("user", "parent"))
    .expect(approval.outcome == "pending" and decisions == 0 and safety)
    .then(attempt("user", "child")).then(attempt("user", "child"))
    .expect(cards(approval, "parent", true) == Set() and decisions == 1 and safety)

  run withdrawTest = init.then(request).then(withdraw).then(attempt("user", "child"))
    .expect(cards(approval, "parent", true) == Set() and decisions == 0 and safety)
}
