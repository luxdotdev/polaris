// -*- mode: Bluespec; -*-
/**
 * Web App access (ENG-1701, ADR 0148): a Host bound to one person admits that person's browsers
 * as Linked Devices on a passkey-backed statement from the pinned issuer. DRAFT, written with
 * the contract (`packages/protocol/src/webAppAccess.ts`) before the Daemon implements it:
 * ENG-1703 adds the mutants, the README mapping and the model-based test with the real code.
 *
 * People and browser keys are small integers; time is a counter. Only the pinned issuer is
 * modelled: a statement from any other fails its signature check before anything here.
 */
module web_app_access {
  pure val PEOPLE = Set(1, 2)
  pure val KEYS = Set(1, 2, 3)
  pure val NOBODY = 0
  /** `WEB_APP_STATEMENT_LIFETIME_S` (15 minutes), in ticks. */
  pure val LIFETIME = 2
  /** `WEB_APP_BROWSER_IDLE_EXPIRY_MS` (14 days), in ticks. */
  pure val IDLE = 4
  /** The real bound is 16 (`WEB_APP_MAX_BROWSERS`). */
  pure val MAX_BROWSERS = 2

  /** A statement as signed: the key and person it binds, whether a passkey backs it, its `exp`. */
  type Statement = { key: int, person: int, passkey: bool, exp: int }
  type Outcome = Nothing | Admitted(int) | Refused(str)

  var now: int
  /** The person this Host is bound to; `NOBODY` while Web App access is off. */
  var bound: int
  /** The Account Server's live browser keys and whose they are; revoking removes one. */
  var registered: int -> int
  /** Every statement the issuer ever signed: a browser, or a thief, may present any of them. */
  var issued: Set[Statement]
  /** The Host's Web App browsers: each key's last session time. */
  var devices: int -> int
  /** Keys unlinked on this Host since it was bound: they never open it again. */
  var unlinked: Set[int]
  /** Open connections: the `exp` of the statement each one last presented. */
  var sessions: int -> int
  /** Announcements nobody acknowledged yet. */
  var pending: Set[int]
  var last: Outcome
  // Ghosts: who each open connection was admitted as, when each key was revoked at the issuer,
  // and every key ever announced since the Host was bound.
  var actsAs: int -> int
  var revokedAt: int -> int
  var announced: Set[int]

  def expired(k: int): bool = devices.keys().contains(k) and now - devices.get(k) > IDLE

  /** What the Host checks of statement `s` on a connection that proved key `k`. */
  def refusal(k: int, s: Statement): str =
    if (bound == NOBODY) "route-off"
    else if (s.person != bound) "person"
    else if (s.key != k) "device"
    else if (not(s.passkey)) "passkey"
    else if (s.exp <= now) "expired"
    else if (unlinked.contains(k) or expired(k)) "unlinked"
    else if (not(devices.keys().contains(k)) and devices.keys().size() >= MAX_BROWSERS)
      "browser-limit"
    else ""

  action init = all {
    now' = 0, bound' = NOBODY, registered' = Map(), issued' = Set(), devices' = Map(),
    unlinked' = Set(), sessions' = Map(), pending' = Set(), last' = Nothing,
    actsAs' = Map(), revokedAt' = Map(), announced' = Set(),
  }

  // ── `webAppAccess.enable` and `disable`, from a Desktop App with user access ──
  action enable(p: int): bool = all {
    bound == NOBODY,
    bound' = p, last' = Nothing,
    now' = now, registered' = registered, issued' = issued, devices' = devices,
    unlinked' = unlinked, sessions' = sessions, pending' = pending, actsAs' = actsAs,
    revokedAt' = revokedAt, announced' = announced,
  }

  action disable = all {
    bound' = NOBODY, devices' = Map(), unlinked' = Set(), sessions' = Map(), pending' = Set(),
    actsAs' = Map(), announced' = Set(), last' = Nothing,
    now' = now, registered' = registered, issued' = issued, revokedAt' = revokedAt,
  }

  // ── The Account Server: a browser key registered after a passkey ceremony, then statements ──
  action register(k: int, p: int): bool = all {
    not(registered.keys().contains(k)),
    registered' = registered.put(k, p), last' = Nothing,
    now' = now, bound' = bound, issued' = issued, devices' = devices, unlinked' = unlinked,
    sessions' = sessions, pending' = pending, actsAs' = actsAs, revokedAt' = revokedAt,
    announced' = announced,
  }

  action issue(k: int): bool = all {
    registered.keys().contains(k),
    issued' = issued.union(Set({
      key: k, person: registered.get(k), passkey: true, exp: now + LIFETIME,
    })),
    last' = Nothing, now' = now, bound' = bound, registered' = registered, devices' = devices,
    unlinked' = unlinked, sessions' = sessions, pending' = pending, actsAs' = actsAs,
    revokedAt' = revokedAt, announced' = announced,
  }

  /** Revoked in Account Settings, signed out, or its sign-in ended: no statement after this. */
  action revoke(k: int): bool = all {
    registered.keys().contains(k),
    registered' = registered.keys().exclude(Set(k)).mapBy(o => registered.get(o)),
    revokedAt' = revokedAt.put(k, now), last' = Nothing,
    now' = now, bound' = bound, issued' = issued, devices' = devices, unlinked' = unlinked,
    sessions' = sessions, pending' = pending, actsAs' = actsAs, announced' = announced,
  }

  // ── A Noise init from a connection that proved key `k`, carrying statement `s` ──
  action connect(k: int, s: Statement): bool = {
    val why = refusal(k, s)
    val isNew = not(devices.keys().contains(k))
    if (why != "") all {
      last' = Refused(why),
      now' = now, bound' = bound, registered' = registered, issued' = issued,
      devices' = devices, unlinked' = unlinked, sessions' = sessions, pending' = pending,
      actsAs' = actsAs, revokedAt' = revokedAt, announced' = announced,
    } else all {
      devices' = devices.put(k, now), sessions' = sessions.put(k, s.exp),
      actsAs' = actsAs.put(k, s.person),
      pending' = if (isNew) pending.union(Set(k)) else pending,
      announced' = announced.union(Set(k)), last' = Admitted(k),
      now' = now, bound' = bound, registered' = registered, issued' = issued,
      unlinked' = unlinked, revokedAt' = revokedAt,
    }
  }

  // ── `webAppAccess.refreshStatement` on an open connection ──
  action refresh(k: int, s: Statement): bool = all {
    sessions.keys().contains(k), refusal(k, s) == "",
    sessions' = sessions.put(k, s.exp), devices' = devices.put(k, now), last' = Admitted(k),
    now' = now, bound' = bound, registered' = registered, issued' = issued,
    unlinked' = unlinked, pending' = pending, actsAs' = actsAs, revokedAt' = revokedAt,
    announced' = announced,
  }

  // ── `devices.unlink` on the Host: cut at once, and for good ──
  action unlink(k: int): bool = all {
    devices.keys().contains(k),
    devices' = devices.keys().exclude(Set(k)).mapBy(o => devices.get(o)),
    sessions' = sessions.keys().exclude(Set(k)).mapBy(o => sessions.get(o)),
    actsAs' = actsAs.keys().exclude(Set(k)).mapBy(o => actsAs.get(o)),
    unlinked' = unlinked.union(Set(k)), pending' = pending.exclude(Set(k)), last' = Nothing,
    now' = now, bound' = bound, registered' = registered, issued' = issued,
    revokedAt' = revokedAt, announced' = announced,
  }

  // ── `webAppAccess.acknowledge`, never from the browser itself ──
  action acknowledge(k: int): bool = all {
    pending.contains(k),
    pending' = pending.exclude(Set(k)), last' = Nothing,
    now' = now, bound' = bound, registered' = registered, issued' = issued, devices' = devices,
    unlinked' = unlinked, sessions' = sessions, actsAs' = actsAs, revokedAt' = revokedAt,
    announced' = announced,
  }

  /** The Host's clock: a connection whose statement lapsed closes. */
  action tick = {
    val open = sessions.keys().filter(k => sessions.get(k) > now + 1)
    all {
      now' = now + 1,
      sessions' = open.mapBy(k => sessions.get(k)), actsAs' = open.mapBy(k => actsAs.get(k)),
      last' = Nothing, bound' = bound, registered' = registered, issued' = issued,
      devices' = devices, unlinked' = unlinked, pending' = pending, revokedAt' = revokedAt,
      announced' = announced,
    }
  }

  action step = {
    nondet k = KEYS.oneOf()
    nondet p = PEOPLE.oneOf()
    nondet proved = KEYS.oneOf()
    nondet s = issued.union(Set({ key: k, person: p, passkey: false, exp: now + LIFETIME })).oneOf()
    any {
      enable(p), disable, register(k, p), issue(k), revoke(k), connect(proved, s),
      refresh(proved, s), unlink(k), acknowledge(k), tick,
    }
  }

  // ── Safety ──────────────────────────────────────────────────────────────────
  /** Nothing is open while the route is off, and every connection acts as the bound person. */
  val onlyTheBoundPerson = sessions.keys().forall(k => bound != NOBODY and actsAs.get(k) == bound)
  /** An open connection holds an unexpired statement and belongs to a device still listed. */
  val sessionsAreVouched =
    sessions.keys().forall(k => sessions.get(k) > now and devices.keys().contains(k))
  /** A key unlinked on the Host has no connection and no device record. */
  val unlinkedStaysOut =
    unlinked.forall(k => not(sessions.keys().contains(k)) and not(devices.keys().contains(k)))
  /** A key revoked at the issuer is off every Host once a statement's lifetime has passed. */
  val revokedEndsWithinLifetime = revokedAt.keys().forall(k =>
    not(registered.keys().contains(k)) and now >= revokedAt.get(k) + LIFETIME
      implies not(sessions.keys().contains(k)))
  /** Every browser in the device list was announced; an announcement waits until acknowledged. */
  val everyBrowserAnnounced =
    devices.keys().subseteq(announced) and pending.subseteq(devices.keys())
  val browsersAreBounded = devices.keys().size() <= MAX_BROWSERS
  val safety = onlyTheBoundPerson and sessionsAreVouched and unlinkedStaysOut
    and revokedEndsWithinLifetime and everyBrowserAnnounced and browsersAreBounded

  val witnessAdmitted = sessions.keys().size() == 0
  val witnessPasskeyRefused = last != Refused("passkey")
}

module web_app_access_test {
  import web_app_access.* from "./web-app-access"

  pure def statement(k: int, p: int, exp: int): Statement =
    { key: k, person: p, passkey: true, exp: exp }

  run boundPersonsBrowserIsAdmittedAndAnnouncedTest = init
    .then(enable(1))
    .then(register(1, 1))
    .then(issue(1))
    .then(connect(1, statement(1, 1, 2)))
    .expect(last == Admitted(1) and pending == Set(1) and safety)
    .then(acknowledge(1)).expect(pending == Set() and safety)

  run anotherPersonIsRefusedTest = init
    .then(enable(1))
    .then(connect(2, statement(2, 2, 2))).expect(last == Refused("person") and safety)

  run gitHubAloneIsRefusedTest = init
    .then(enable(1))
    .then(connect(1, { key: 1, person: 1, passkey: false, exp: 2 }))
    .expect(last == Refused("passkey") and safety)

  run aStolenStatementNeedsItsKeyTest = init
    .then(enable(1))
    .then(connect(2, statement(1, 1, 2))).expect(last == Refused("device") and safety)

  run routeOffAdmitsNobodyTest = init
    .then(connect(1, statement(1, 1, 2))).expect(last == Refused("route-off"))
    .then(enable(1))
    .then(connect(1, statement(1, 1, 2)))
    .then(disable).expect(sessions == Map() and devices == Map() and safety)

  run unlinkCutsAtOnceAndForGoodTest = init
    .then(enable(1))
    .then(connect(1, statement(1, 1, 2)))
    .then(unlink(1)).expect(sessions == Map() and safety)
    .then(connect(1, statement(1, 1, 2))).expect(last == Refused("unlinked") and safety)

  run revokedBrowserEndsWithinAStatementTest = init
    .then(enable(1))
    .then(register(1, 1))
    .then(issue(1))
    .then(connect(1, statement(1, 1, 2)))
    .then(revoke(1))
    .then(issue(1)).fail()

  run aLapsedStatementClosesTheConnectionTest = init
    .then(enable(1))
    .then(connect(1, statement(1, 1, 2)))
    .then(tick).expect(sessions.keys() == Set(1))
    .then(tick).expect(sessions == Map() and safety)
    .then(connect(1, statement(1, 1, 2))).expect(last == Refused("expired"))

  run anIdleBrowserExpiresTest = init
    .then(enable(1))
    .then(connect(1, statement(1, 1, 2)))
    .then(tick).then(tick).then(tick).then(tick).then(tick)
    .then(connect(1, statement(1, 1, 9))).expect(last == Refused("unlinked") and safety)

  run browsersAreBoundedTest = init
    .then(enable(1))
    .then(connect(1, statement(1, 1, 2)))
    .then(connect(2, statement(2, 1, 2)))
    .then(connect(3, statement(3, 1, 2))).expect(last == Refused("browser-limit") and safety)
}
