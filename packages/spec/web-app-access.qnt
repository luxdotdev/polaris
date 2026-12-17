// -*- mode: Bluespec; -*-
/**
 * Web App access (ENG-1703, ADR 0148). One Host, one pinned issuer, one connection per browser.
 * A key stands for the Noise key and relay address together. Time is in seconds; the clock can
 * jump to a deadline. See README.md for the mapping to the Daemon and the Account Server.
 */
module web_app_access_model {
  /** The regression to plant, empty for the real model. */
  const BUG: str

  pure val PEOPLE = Set(1, 2)
  pure val KEYS = Set(1, 2, 3)
  pure val PASSKEYS = Set(1, 2)
  pure val NOBODY = 0
  pure val DAY = 24 * 60 * 60
  pure val LIFETIME = 15 * 60
  pure val IDLE = 14 * DAY
  pure val MAX_AGE = 30 * DAY
  pure val SKEW = 30
  /** The real bound is 16 (`WEB_APP_MAX_BROWSERS`). */
  pure val MAX_BROWSERS = 2

  type Registration = { person: int, authTime: int }
  type Statement = { key: int, person: int, passkey: bool, authTime: int, exp: int }
  type Outcome = Nothing | Admitted(int) | Refused(str)
  /** Host history: explicit unlink, or idle expiry with the key's last activity time. */
  type Removal = Unlinked(int) | Idle((int, int))
  /** Browser admissions use arrival sequence numbers; passkey changes use feed revisions. */
  type Announcement = BrowserAdmitted(int) | PasskeyAdded((int, int)) | PasskeyRemoved((int, int))
  type State = {
    now: int, bound: int,
    // The Account Server and every statement it ever issued, even after revocation.
    registered: int -> Registration, issued: Set[Statement],
    // Last activity and statement per browser; Host-wide Noise key restrictions outlive bindings.
    devices: int -> int, sessions: int -> Statement, unlinked: Set[int], expiredAt: int -> int,
    passkeys: Set[int], pending: Set[Announcement], last: Outcome,
    // Ghosts: issuer revocations, Host removals, feed history and authorised acknowledgements.
    arrivals: List[int], revokedAt: int -> int, removals: Set[Removal], feeds: List[Set[int]], acknowledged: Set[Announcement],
  }
  var s: State

  pure val empty: State = {
    now: 0, bound: NOBODY, registered: Map(), issued: Set(), devices: Map(), unlinked: Set(),
    sessions: Map(), expiredAt: Map(), passkeys: Set(), pending: Set(), last: Nothing,
    arrivals: [], revokedAt: Map(), removals: Set(), feeds: [Set()], acknowledged: Set(),
  }
  action init = s' = empty

  // ── `webAppAccess.enable` and `disable`, from a Desktop App with User access ──
  action enable(p: int): bool = all {
    s.bound == NOBODY,
    s' = { ...s, bound: p, last: Nothing },
  }

  pure def isArrival(a: Announcement): bool = match a {
    | BrowserAdmitted(_) => true
    | _ => false
  }

  action disable = s' = {
    ...empty, now: s.now, registered: s.registered, issued: s.issued, revokedAt: s.revokedAt,
    removals: s.removals, arrivals: s.arrivals,
    pending: s.pending.filter(isArrival), acknowledged: s.acknowledged.filter(isArrival),
    unlinked: if (BUG == "disable") s.unlinked.union(s.devices.keys())
      else if (BUG == "rebind") Set() else s.unlinked,
    expiredAt: if (BUG == "rebind") Map() else s.expiredAt,
  }

  // ── Account Server: registration issues a statement; renewal keeps the original ceremony time ──
  pure def statement(k: int, p: int, authTime: int, at: int): Statement =
    { key: k, person: p, passkey: true, authTime: authTime, exp: at + LIFETIME }

  action register(k: int, p: int): bool = all {
    not(s.registered.keys().contains(k)) or s.registered.get(k).person == p,
    s' = { ...s, registered: s.registered.put(k, { person: p, authTime: s.now }),
      issued: s.issued.union(Set(statement(k, p, s.now, s.now))), last: Nothing },
  }

  action issue(k: int): bool = all {
    s.registered.keys().contains(k),
    {
      val r = s.registered.get(k)
      all {
        s.now - r.authTime < MAX_AGE,
        s' = { ...s, issued: s.issued.union(Set(statement(k, r.person, r.authTime, s.now))), last: Nothing },
      }
    },
  }

  action revoke(k: int): bool = all {
    s.registered.keys().contains(k),
    s' = { ...s, registered: s.registered.keys().exclude(Set(k)).mapBy(o => s.registered.get(o)),
      revokedAt: s.revokedAt.put(k, s.now), last: Nothing },
  }

  // ── Noise init and `webAppAccess.refreshStatement` use the same gate ──
  def refusal(k: int, st: Statement): str =
    if (s.bound == NOBODY) "route-off"
    else if (st.person != s.bound) "person"
    else if (st.exp <= s.now and not(BUG == "expiry" and st.exp == s.now)) "expired"
    else if (not(st.passkey) and BUG != "passkey") "passkey"
    else if ((s.now - st.authTime > MAX_AGE or st.authTime > s.now + SKEW) and BUG != "stale") "passkey-stale"
    else if (st.key != k and BUG != "key") "device"
    else if (s.unlinked.contains(k) and BUG != "unlink") "unlinked"
    else if (s.expiredAt.keys().contains(k) and st.authTime <= s.expiredAt.get(k)
      and not(BUG == "ceremony" and st.authTime == s.expiredAt.get(k))) "passkey-stale"
    else if (not(s.devices.keys().contains(k)) and s.devices.keys().size() >= MAX_BROWSERS)
      "browser-limit"
    else ""

  action connect(k: int, st: Statement): bool = {
    val why = refusal(k, st)
    val isNew = not(s.devices.keys().contains(k))
    s' = if (why != "") { ...s, last: Refused(why) }
      else { ...s, devices: s.devices.put(k, s.now), sessions: s.sessions.put(k, st),
        arrivals: if (isNew) s.arrivals.append(k) else s.arrivals,
        pending: if (isNew) s.pending.union(Set(BrowserAdmitted(s.arrivals.length() + 1))) else s.pending,
        last: Admitted(k) }
  }

  action refresh(k: int, st: Statement): bool = all {
    s.sessions.keys().contains(k),
    if (refusal(k, st) == "" and st.exp <= s.sessions.get(k).exp)
      s' = { ...s, last: Refused("expired") }
    else connect(k, st),
  }

  // ── Unlink blocks the Noise key permanently; idle expiry requires a later ceremony ──
  def without(removed: Set[int], at: int): State = {
    val keep = s.devices.keys().exclude(removed)
    val open = s.sessions.keys().exclude(removed).filter(k => s.sessions.get(k).exp > at)
    { ...s, now: at, devices: keep.mapBy(k => s.devices.get(k)),
      sessions: open.mapBy(k => s.sessions.get(k)), last: Nothing }
  }

  action unlink(k: int): bool = all {
    s.devices.keys().contains(k),
    s' = { ...without(Set(k), s.now), unlinked: s.unlinked.union(Set(k)),
      removals: s.removals.union(Set(Unlinked(k))) },
  }

  action tick(seconds: int): bool = {
    val at = s.now + seconds
    val threshold = if (BUG == "idle") IDLE + 1 else IDLE
    val idle = s.devices.keys().filter(k => at - s.devices.get(k) >= threshold)
    // The deadline is when the browser expired, not when the Host noticed.
    val deadlines = idle.fold(s.expiredAt, (m, k) => m.put(k, s.devices.get(k) + IDLE))
    s' = { ...without(idle, at), expiredAt: deadlines,
      unlinked: if (BUG == "tombstone") s.unlinked.union(idle) else s.unlinked,
      removals: s.removals.union(idle.map(k => Idle((k, s.devices.get(k))))) }
  }

  // ── `WebAppHostFeed`: only changes by passkey ID; the first comparison is against empty ──
  action feed(current: Set[int]): bool = {
    val revision = s.feeds.length()
    val added = current.exclude(s.passkeys).map(id => PasskeyAdded((id, revision)))
    val removed = if (BUG == "removal") Set()
      else s.passkeys.exclude(current).map(id => PasskeyRemoved((id, revision)))
    all {
      s.bound != NOBODY,
      s' = { ...s, passkeys: current, feeds: s.feeds.append(current), last: Nothing,
        pending: if (BUG == "initial" and revision == 1) s.pending
          else s.pending.union(added).union(removed) },
    }
  }

  action acknowledge(a: Announcement, browser: bool): bool = all {
    s.pending.contains(a) or s.acknowledged.contains(a),
    s' = if (browser and BUG != "ack") { ...s, last: Refused("web-app-browser") }
      else { ...s, pending: s.pending.exclude(Set(a)), last: Nothing,
        acknowledged: if (browser) s.acknowledged else s.acknowledged.union(Set(a)) },
  }

  // A signed statement can be replayed after expiry or revocation, or presented on another key.
  action present = {
    nondet st = s.issued.oneOf()
    nondet proved = KEYS.oneOf()
    any { connect(st.key, st), connect(proved, st), refresh(st.key, st) }
  }

  // Exercise the Host's checks even when a conforming Account Server would refuse to issue.
  action invalid(k: int, p: int): bool = {
    val fresh = statement(k, p, s.now, s.now)
    nondet st = Set({ ...fresh, passkey: false }, { ...fresh, authTime: s.now - MAX_AGE - 1 },
      { ...fresh, exp: s.now }).oneOf()
    connect(k, st)
  }

  // Probe the ceremony boundary with a newly issued statement for a registered key.
  action afterIdle = {
    nondet k = s.expiredAt.keys().intersect(s.registered.keys()).oneOf()
    val deadline = s.expiredAt.get(k)
    nondet ceremony = Set(deadline - 1, deadline, s.now).oneOf()
    connect(k, statement(k, s.registered.get(k).person, ceremony, s.now))
  }

  action step = {
    nondet k = KEYS.oneOf()
    nondet p = PEOPLE.oneOf()
    nondet seconds = Set(1, LIFETIME, IDLE - 1, IDLE, MAX_AGE).oneOf()
    nondet current = PASSKEYS.powerset().oneOf()
    any {
      enable(p), disable, register(k, p), issue(k), revoke(k), present, invalid(k, p), afterIdle,
      unlink(k), tick(seconds), feed(current),
      {
        nondet a = s.pending.oneOf()
        nondet browser = Bool.oneOf()
        acknowledge(a, browser)
      },
    }
  }

  // ── Safety ──────────────────────────────────────────────────────────────────
  /** Check ceremony age when presented, not when an already-admitted connection expires. */
  val sessionsAreVouched = s.sessions.keys().forall(k => all {
    s.bound != NOBODY, s.devices.keys().contains(k),
    {
      val st = s.sessions.get(k)
      val at = s.devices.get(k)
      st.key == k and st.person == s.bound and st.passkey and st.exp > s.now
        and at - st.authTime <= MAX_AGE and st.authTime <= at + SKEW
    },
  })
  val revokedEndsWithinLifetime = s.revokedAt.keys().forall(k =>
    not(s.registered.keys().contains(k)) and s.now >= s.revokedAt.get(k) + LIFETIME
      implies not(s.sessions.keys().contains(k)))
  /** Only explicit unlinks are permanent; neither disabling nor rebinding rewrites history. */
  val unlinkedStaysOut = s.devices.keys().intersect(s.unlinked) == Set()
    and s.unlinked == KEYS.filter(k => s.removals.contains(Unlinked(k)))
  /** Every remembered deadline is the latest actual expiry, and no ceremony at or before it suffices. */
  val idleNeedsFreshCeremony = all {
    s.devices.keys().forall(k => s.now - s.devices.get(k) < IDLE),
    s.removals.forall(r => match r {
      | Unlinked(_) => true
      | Idle(pair) => s.expiredAt.keys().contains(pair._1) and s.expiredAt.get(pair._1) >= pair._2 + IDLE
    }),
    s.expiredAt.keys().forall(k => s.removals.contains(Idle((k, s.expiredAt.get(k) - IDLE)))),
    s.sessions.keys().intersect(s.expiredAt.keys()).forall(k => s.sessions.get(k).authTime > s.expiredAt.get(k)),
  }
  /** Independently reconstruct every change by comparing membership in consecutive snapshots. */
  val expected = s.feeds.indices().exclude(Set(0)).fold(s.arrivals.indices().map(i => BrowserAdmitted(i + 1)),
    (events, i) => {
      val changed = PASSKEYS.filter(id => s.feeds[i].contains(id) != s.feeds[i - 1].contains(id))
      events.union(changed.map(id => if (s.feeds[i].contains(id)) PasskeyAdded((id, i))
        else PasskeyRemoved((id, i))))
    })
  val announcementsPersist = s.pending.union(s.acknowledged) == expected
    and s.pending.intersect(s.acknowledged) == Set()
  val safety = sessionsAreVouched and revokedEndsWithinLifetime and unlinkedStaysOut
    and idleNeedsFreshCeremony and announcementsPersist and s.devices.keys().size() <= MAX_BROWSERS
}

module web_app_access {
  import web_app_access_model(BUG="").*
}

module web_app_access_test {
  import web_app_access_model(BUG="").*

  run boundPersonsBrowserIsAdmittedAndAnnouncedOnceTest = init
    .then(enable(1)).then(register(1, 1))
    .then(connect(1, statement(1, 1, 0, 0)))
    .expect(s.last == Admitted(1) and s.pending == Set(BrowserAdmitted(1)) and safety)
    .then(acknowledge(BrowserAdmitted(1), true))
    .expect(s.last == Refused("web-app-browser") and s.pending == Set(BrowserAdmitted(1)) and safety)
    .then(acknowledge(BrowserAdmitted(1), false)).then(acknowledge(BrowserAdmitted(1), false))
    .then(connect(1, statement(1, 1, 0, 0))).expect(s.pending == Set() and safety)

  run anotherPersonIsRefusedTest = init
    .then(enable(1))
    .then(connect(2, statement(2, 2, 0, 0))).expect(s.last == Refused("person") and safety)

  run gitHubAloneIsRefusedTest = init
    .then(enable(1))
    .then(connect(1, { key: 1, person: 1, passkey: false, authTime: 0, exp: LIFETIME }))
    .expect(s.last == Refused("passkey") and safety)

  run aStolenStatementNeedsItsKeyTest = init
    .then(enable(1))
    .then(connect(2, statement(1, 1, 0, 0))).expect(s.last == Refused("device") and safety)

  run routeOffAdmitsNobodyTest = init
    .then(connect(1, statement(1, 1, 0, 0))).expect(s.last == Refused("route-off"))
    .then(enable(1)).then(connect(1, statement(1, 1, 0, 0))).then(feed(Set(1)))
    .then(disable).expect(s.sessions == Map() and s.devices == Map() and s.pending == Set(BrowserAdmitted(1)) and safety)
    .then(enable(2)).then(feed(Set(1))).expect(s.pending == Set(BrowserAdmitted(1), PasskeyAdded((1, 1))) and safety)

  run unlinkCutsAtOnceAndSurvivesEveryBindingTest = init
    .then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(unlink(1)).expect(s.sessions == Map() and s.pending == Set(BrowserAdmitted(1)) and safety)
    .then(connect(1, statement(1, 1, 0, 0))).expect(s.last == Refused("unlinked") and safety)
    .then(disable).then(enable(1)).then(tick(1))
    .then(connect(1, statement(1, 1, 1, 1))).expect(s.last == Refused("unlinked") and safety)
    .then(disable).then(enable(2)).then(tick(MAX_AGE))
    .then(connect(1, statement(1, 2, MAX_AGE + 1, MAX_AGE + 1)))
    .expect(s.last == Refused("unlinked") and safety)

  run ordinaryDisableDoesNotBlockActiveKeysTest = init
    .then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(disable).then(enable(1))
    .then(connect(1, statement(1, 1, 0, 0))).expect(s.last == Admitted(1) and safety)
    .then(disable).then(enable(2))
    .then(connect(1, statement(1, 2, 0, 0))).expect(s.last == Admitted(1) and safety)

  run revokedBrowserGetsNoNewStatementTest = init
    .then(register(1, 1)).then(revoke(1)).then(issue(1)).fail()

  run revocationAndReplayEndAtExpiryTest = init
    .then(enable(1)).then(register(1, 1)).then(revoke(1))
    .then(tick(LIFETIME - 1)).then(connect(1, statement(1, 1, 0, 0)))
    .expect(s.sessions.keys() == Set(1) and safety)
    .then(tick(1)).expect(s.sessions == Map() and safety)
    .then(connect(1, statement(1, 1, 0, 0))).expect(s.last == Refused("expired") and safety)

  run aRefreshExtendsOnlyWithAValidStatementTest = init
    .then(enable(1)).then(register(1, 1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(tick(1)).then(refresh(1, statement(1, 1, 0, 0)))
    .expect(s.last == Refused("expired") and s.devices.get(1) == 0 and safety)
    .then(issue(1)).then(refresh(1, statement(1, 1, 0, 1)))
    .then(tick(LIFETIME - 1)).expect(s.sessions.keys() == Set(1) and safety)
    .then(refresh(1, statement(1, 1, 0, 0))).expect(s.last == Refused("expired"))
    .then(tick(1)).expect(s.sessions == Map() and safety)

  run ceremonyAgeIsCheckedOnBothAdmissionAndRefreshTest = init
    .then(enable(1)).then(register(1, 1)).then(tick(MAX_AGE - 1)).then(issue(1))
    .then(tick(1)).then(connect(1, statement(1, 1, 0, MAX_AGE - 1)))
    .expect(s.last == Admitted(1) and safety)
    .then(tick(1)).then(refresh(1, statement(1, 1, 0, MAX_AGE - 1)))
    .expect(s.last == Refused("passkey-stale") and s.devices.get(1) == MAX_AGE and safety)
    .then(connect(1, statement(1, 1, 0, MAX_AGE - 1)))
    .expect(s.last == Refused("passkey-stale") and safety)
    .then(register(1, 1)).then(refresh(1, statement(1, 1, MAX_AGE + 1, MAX_AGE + 1)))
    .expect(s.last == Admitted(1) and safety)

  run aFutureCeremonyHasOnlyTheClockAllowanceTest = init
    .then(enable(1)).then(connect(1, statement(1, 1, SKEW, 0))).expect(s.last == Admitted(1))
    .then(connect(1, statement(1, 1, SKEW + 1, 0)))
    .expect(s.last == Refused("passkey-stale") and safety)

  run idleRequiresANewerCeremonyEvenAfterRebindingTest = init
    .then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(acknowledge(BrowserAdmitted(1), false))
    .then(tick(IDLE)).then(disable).then(enable(2)).then(tick(1))
    .then(connect(1, statement(1, 2, 0, IDLE + 1))).expect(s.last == Refused("passkey-stale") and safety)
    .then(connect(1, statement(1, 2, IDLE, IDLE + 1))).expect(s.last == Refused("passkey-stale") and safety)
    .then(connect(1, statement(1, 2, IDLE + 1, IDLE + 1)))
    .expect(s.last == Admitted(1) and s.pending == Set(BrowserAdmitted(2)) and safety)
    .then(disable).then(enable(2))
    .then(connect(1, statement(1, 2, IDLE, IDLE + 1))).expect(s.last == Refused("passkey-stale") and safety)

  run laterSweepsRememberTheLatestDeadlineNotTheSweepTimeTest = init
    .then(enable(1)).then(connect(1, statement(1, 1, 0, 0))).then(tick(IDLE + 2))
    .then(connect(1, statement(1, 1, IDLE + 1, IDLE + 2))).expect(s.last == Admitted(1) and safety)
    .then(tick(IDLE + 1))
    .then(connect(1, statement(1, 1, IDLE + 1, 2 * IDLE + 3))).expect(s.last == Refused("passkey-stale") and safety)
    .then(connect(1, statement(1, 1, 2 * IDLE + 3, 2 * IDLE + 3))).expect(s.last == Admitted(1) and safety)

  run idleExpiryFreesASlotAtTheDeadlineTest = init
    .then(enable(1)).then(connect(1, statement(1, 1, 0, 0))).then(connect(2, statement(2, 1, 0, 0)))
    .then(connect(3, statement(3, 1, 0, 0))).expect(s.last == Refused("browser-limit") and safety)
    .then(tick(IDLE - 1)).then(connect(2, statement(2, 1, 0, IDLE - 1)))
    .expect(s.last == Admitted(2) and s.devices.keys() == Set(1, 2) and safety)
    .then(tick(1)).expect(s.devices.keys() == Set(2) and s.pending == Set(BrowserAdmitted(1), BrowserAdmitted(2)) and safety)
    .then(connect(1, statement(1, 1, IDLE, IDLE))).expect(s.last == Refused("passkey-stale") and safety)
    .then(connect(3, statement(3, 1, IDLE, IDLE))).expect(s.last == Admitted(3) and safety)

  run passkeyChangesAreAnnouncedExactlyOncePerChangeTest = init
    .then(enable(1)).then(feed(Set(1, 2)))
    .expect(s.pending == Set(PasskeyAdded((1, 1)), PasskeyAdded((2, 1))) and safety)
    .then(acknowledge(PasskeyAdded((1, 1)), false)).then(feed(Set(2, 1)))
    .expect(s.pending == Set(PasskeyAdded((2, 1))) and safety)
    .then(feed(Set(1))).then(feed(Set(1, 2)))
    .expect(s.pending == Set(PasskeyAdded((2, 1)), PasskeyRemoved((2, 3)), PasskeyAdded((2, 4))) and safety)
    .then(acknowledge(PasskeyRemoved((2, 3)), true)).expect(s.last == Refused("web-app-browser") and safety)
    .then(acknowledge(PasskeyRemoved((2, 3)), false))
    .expect(s.pending == Set(PasskeyAdded((2, 1)), PasskeyAdded((2, 4))) and safety)

  run aDisabledHostDoesNotPollTest = init.then(feed(Set(1))).fail()
}

module web_app_access_key_mutant {
  import web_app_access_model(BUG="key").*
  run wrongKeyTest = init.then(enable(1)).then(connect(2, statement(1, 1, 0, 0)))
    .expect(s.last == Admitted(2) and not(safety))
}

module web_app_access_passkey_mutant {
  import web_app_access_model(BUG="passkey").*
  run noPasskeyTest = init.then(enable(1))
    .then(connect(1, { key: 1, person: 1, passkey: false, authTime: 0, exp: LIFETIME }))
    .expect(s.last == Admitted(1) and not(safety))
}

module web_app_access_stale_mutant {
  import web_app_access_model(BUG="stale").*
  run staleCeremonyTest = init.then(enable(1)).then(tick(MAX_AGE + 1))
    .then(connect(1, statement(1, 1, 0, MAX_AGE))).expect(s.last == Admitted(1) and not(safety))
}

module web_app_access_expiry_mutant {
  import web_app_access_model(BUG="expiry").*
  run atExpiryTest = init.then(enable(1)).then(tick(LIFETIME))
    .then(connect(1, statement(1, 1, 0, 0))).expect(s.last == Admitted(1) and not(safety))
}

module web_app_access_unlink_mutant {
  import web_app_access_model(BUG="unlink").*
  run reconnectAfterUnlinkTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(unlink(1)).then(connect(1, statement(1, 1, 0, 0)))
    .expect(s.last == Admitted(1) and not(safety))
}

module web_app_access_idle_mutant {
  import web_app_access_model(BUG="idle").*
  run oneSecondTooLongTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(tick(IDLE)).expect(s.devices.keys() == Set(1) and not(safety))
}

module web_app_access_rebind_mutant {
  import web_app_access_model(BUG="rebind").*
  run forgottenUnlinkTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(unlink(1)).then(disable).then(enable(2)).then(connect(1, statement(1, 2, 0, 0)))
    .expect(s.last == Admitted(1) and not(safety))
}

module web_app_access_ceremony_mutant {
  import web_app_access_model(BUG="ceremony").*
  run ceremonyAtDeadlineTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(tick(IDLE)).then(connect(1, statement(1, 1, IDLE, IDLE)))
    .expect(s.last == Admitted(1) and not(safety))
}

module web_app_access_disable_mutant {
  import web_app_access_model(BUG="disable").*
  run disableBlocksAnActiveKeyTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(disable).then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .expect(s.last == Refused("unlinked") and not(safety))
}

module web_app_access_tombstone_mutant {
  import web_app_access_model(BUG="tombstone").*
  run idleBlocksAFreshCeremonyTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(tick(IDLE + 1)).then(connect(1, statement(1, 1, IDLE + 1, IDLE + 1)))
    .expect(s.last == Refused("unlinked") and not(safety))
}

module web_app_access_initial_mutant {
  import web_app_access_model(BUG="initial").*
  run silentFirstFeedTest = init.then(enable(1)).then(feed(Set(1)))
    .expect(s.pending == Set() and not(safety))
}

module web_app_access_removal_mutant {
  import web_app_access_model(BUG="removal").*
  run silentRemovalTest = init.then(enable(1)).then(feed(Set(1))).then(feed(Set()))
    .expect(s.pending == Set(PasskeyAdded((1, 1))) and not(safety))
}

module web_app_access_ack_mutant {
  import web_app_access_model(BUG="ack").*
  run browserHidesArrivalTest = init.then(enable(1)).then(connect(1, statement(1, 1, 0, 0)))
    .then(acknowledge(BrowserAdmitted(1), true)).expect(s.pending == Set() and not(safety))
}
