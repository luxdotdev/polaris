// -*- mode: Bluespec; -*-
/**
 * Polaris: the event store, its live subscribers, Client feeds and approvals.
 *
 * An abstract model of how commands become committed events and how every
 * Client comes to see exactly the committed sequence, across group commits,
 * retries, slow subscribers, reconnects and Daemon crashes. See README.md for
 * how each variable and action maps to the code and what is left out.
 *
 * Instances at the end of the file:
 *   - `current`:  the code as it is.
 *   - `finding1`, `finding2`, `finding3`: the code before each ENG-209 fix; each
 *     must violate `safety` (`scripts/check.ts` checks that it still does).
 *   - `small`:    a smaller `current`, for Apalache.
 *   - `stop`:     `current` with Clients also stopping Turns (ENG-1131).
 */
module polaris {
  import quota_ownership.* from "./quota-ownership"
  // SessionSetupChanged is capability-gated metadata; setup failures use Session failure,
  // outside this Turn/approval abstraction (README mapping and real preparation tests).
  // SetModel serviceTier and Daybreak are Session metadata: refused during a Turn, recorded on the next Turn.
  // Turn commands here assume a valid Model pick. Invalid replayed picks are refused before decideClient.
  // ── Parameters ────────────────────────────────────────────────────────────

  /**
   * Finding 1: `HostConnection` opened its host feed with `gapless: true`
   * (resume.ts), so a sequence gap made the feed reopen from its last sequence.
   */
  const HOST_FEED_GAPLESS: bool
  /**
   * Finding 2: Archive was refused with a Turn in flight only in the live
   * states, so Starting (which the spec counts as Working) and In Terminal
   * archived with the Turn still working and its approvals pending.
   */
  const ARCHIVE_IGNORES_TURN: bool
  /** Finding 3: the engine recorded an approval request whatever the state of its Turn. */
  const RECORDS_LATE_REQUESTS: bool
  /** Finding 4: Continue reopened an Interrupted Turn the user had already accepted. */
  const CONTINUES_ACCEPTED: bool
  /** ENG-1266 mutant: folding a late item reopens the last ended Turn. */
  const LATE_ITEM_REOPENS_TURN: bool
  /** Clients also accept Turns and record Verdicts (the `review` and `finding4` instances). */
  const REVIEW_COMMANDS: bool
  /** Harnesses also stop Turns at usage limits (the `current` instance; the mutants predate it). */
  const USAGE_LIMITS: bool
  /**
   * Clients also remove the Workspace, which holds every session (the `removal` instance).
   * Removal purges the sessions from the read model; the log keeps their events (ADR 0086).
   */
  const WORKSPACE_REMOVAL: bool
  /**
   * Clients also stop Turns (the `stop` instance, ENG-1131): Interrupt is recorded, the Harness
   * ends the Turn, or the grace runs out. Then the Daemon ends it and closes the Harness where
   * that stops the work; where it wouldn't, the Turn stays in flight until Stop is forced.
   */
  const INTERRUPTS: bool
  /**
   * A stream's upstream dies (a chunk fails to decode, ENG-492): "none" never; "fails" ends the
   * feed visibly (resume.ts); "freezes" is finding 5, the pump ending with the feed left open.
   * Beside "none", upstreams may also be interrupted (the connection closes) and caches overflow.
   * "freshOnce" is "fails" with the ENG-1479 mutant: the fresh-Snapshot request lasts one open.
   */
  const FEED_DEFECT: str
  /**
   * Clients mark sessions seen (ADR 0140): "off" never; "on" as the code decides it; "recommits"
   * is a mutant whose MarkSessionSeen commits even for a session already seen.
   */
  const UNSEEN: str
  /** One fault in the core model, or "none" for production behavior. */
  const CORE_MUTANT: str
  /** Client devices, each with a feed per stream. */
  const CLIENTS: Set[str]
  /** Agent Sessions; recovery visits them in this order (any order gives the same result). */
  const SESSION_LIST: List[str]
  /** Command ids the Clients may use. */
  const CMD_IDS: Set[str]
  /** Approval requests a Harness may open, and their session. Each id is used once. */
  const REQUESTS: Set[str]
  const REQUEST_SESSION: str -> str
  /** `StoreConfig.subscriberCapacity`. */
  const CAPACITY: int
  /** Bounds that keep the state space finite: Clients and Harnesses stop adding events at MAX_LOG. */
  const MAX_LOG: int
  const MAX_CRASHES: int

  pure val SESSIONS: Set[str] = SESSION_LIST.foldl(Set(), (acc, s) => acc.union(Set(s)))
  pure val HOST = "host"
  pure val STREAMS: Set[str] = SESSIONS.union(Set(HOST))
  /** Bounds that keep the state space finite. */
  pure val MAX_QUEUE = 3
  pure val NONE = -1

  // ── Types ─────────────────────────────────────────────────────────────────

  type EventKind =
    | TurnStarted({ continued: bool, owner: OwnerStamp })
    | UserTurnStarted // accepted input delivered after an autonomous Turn ended
    | TurnEnded(str) // "completed" | "interrupted" | "failed"
    | InterruptRequested // Stop asked for the Turn in flight
    | InterruptUnconfirmed // the grace ran out and closing the Harness wouldn't stop the Turn
    | ItemCompleted(int) // reported Turn number; session-only, omitted from the host stream
    | StateChanged(str) // "working" | "needs-you" | "idle" | "dormant" | "failed" | "limited" | "archived"
    | ApprovalRequested(str)
    | ApprovalResolved({ req: str, by: str })
    | ApprovalWithdrawn({ req: str, by: str }) // by "harness" | "daemon"
    | TurnsAccepted(int) // accepted through this Turn number
    | ReviewRecorded // a Verdict or Risk Summary event: no session, and off the host stream
    | WorkspaceRemoved // host stream: purges every session of the Workspace from the model
    | SeenChanged // `SessionSeenChanged`: a Client saw the session, so it is no longer Unseen

  // Stream replays exercise ordinary Sessions; their fresh Turns carry explicit null.
  pure def sessionStart(continued: bool): EventKind = TurnStarted({ continued: continued, owner: Standalone })

  /** A committed event. `cmd` is the command id, "" for events the Daemon records on its own. */
  type Event = { seq: int, session: str, cmd: str, kind: EventKind }

  type Command =
    | SendTurn(str)
    | Continue(str)
    | Retry(str)
    | Respond({ session: str, req: str })
    | Archive(str)
    | Unarchive(str)
    | AcceptTurns({ session: str, through: int })
    | RecordVerdict
    | RemoveWorkspace
    | Interrupt(str)
    | InterruptTurn({ session: str, turn: int }) // `Interrupt { turnId }`: Stop that Turn only
    | ForceStop(str) // `Interrupt { force: true }`: restart the Harness server under the Turn
    | MarkSeen(str) // `MarkSessionSeen`: the user looked at the session on a Client

  type HarnessEvent =
    | HRequest(str)
    | HWithdraw(str)
    | HExpire(str) // the Daemon withdraws a Secret Request that timed out (ADR 0089)
    | HItem
    | HInputRefused // a durable item for a deferred prompt or a steer the Session cannot take
    | HTurnStarted
    | HUserTurnStarted
    | HTurnEnded
    | HTurnFailed
    | HTurnLimited // failed at a usage limit: Interrupted, so Continue picks it up
    | HTurnInterrupted // the Harness ends the Turn it was asked to stop
    | HStopUnattended // the Daemon: Stop cancelled delivery before the Harness could run the Turn
    | HStopUnattendedAttached // the same, but the already-attached Harness stays live
    | HStopExpired // the Daemon: the grace after InterruptRequested ran out (`interruptDeadline`)
    | HStopStuck // the Daemon: the grace ran out on a server that closing wouldn't stop
    | HStopForced // the Daemon: a forced Stop restarted the server (`reactors.ts` `forceStop`)
    | HStopForceFailed // the Daemon: a forced Stop couldn't restart the server; the Turn says so
    | HServerLost // the Daemon: another session's forced Stop restarted this one's server
    | HCrashed // the Harness process died: its Turn fails, or an Idle session goes Dormant (ENG-1172)

  /**
   * Something waiting for the next group commit. A Harness report carries the
   * Turn it is about (the session's `turns` when the Harness reported it),
   * as the code's reports carry a `turnId`.
   */
  type Work =
    | ClientCmd({ id: str, client: str, cmd: Command })
    | HarnessEv({ session: str, ev: HarnessEvent, turn: int })

  /** `command_receipts`: the last sequence written (0: accepted, nothing written), or a rejection. */
  type Receipt = NoReceipt | Applied(int) | Refused

  /** What the Client hears back from `dispatch`. */
  type Outcome = Ok(int) | Dup(int) | Rejected

  type Settlement = { id: str, outcome: Outcome }

  /** What a stream sends, in order: a Snapshot or a replay, `Synchronized`, then live events. */
  type Item = Snap(int) | Ev(int) | Sync(int)

  type FeedKey = (str, str) // (Client, stream)

  /** The Daemon side of one open stream: the hub subscriber and what is still in flight. */
  type Sub = {
    phase: str, // "closed" | "registered" | "open" | "frozen" (finding 5)
    after: int, // afterSequence it was opened with (NONE: null)
    cut: int,
    pre: List[Item], // snapshot or replay, then Synchronized
    buf: List[int], // the bounded hub queue (sequences)
    dropped: bool, // fell CAPACITY behind: removed from the hub, ends once drained
    epoch: int, // the Client connection it was opened on
  }

  /** A Client's connection to the Daemon (`HostConnection`): its epoch, and whether it is up. */
  type Conn = { epoch: int, live: bool }

  /**
   * The Client side (`makeFeed`): survives reconnects and Daemon restarts.
   * `synchronized`: the current upstream delivered its catch-up marker.
   * `failed`: a defect ended it; its subscribers saw the failure and it never resubscribes.
   * One Sub per feed: the feed serializes joins and leaves, so one upstream runs at a time.
   * `base`: it holds a Snapshot, the base a local subscriber's replay starts from.
   * `fresh`: the mutant's pending request for a fresh Snapshot ("freshOnce").
   * `minEpoch`: the connection epoch its next open waits for.
   */
  type Feed = {
    last: int, seen: List[int], synchronized: bool, failed: bool, base: bool, fresh: bool, minEpoch: int
  }

  /**
   * `requested` lists requests in the order they were opened (the order the
   * engine withdraws them in). `turns` counts the Turns started (the latest
   * one's number: a Continue resumes the same Turn, as it keeps its id).
   * `archivedSinceTurn`: archived after the last Turn started or ended.
   * `accepted`: the Turn number accepted through (0: none).
   * `removed`: its Workspace was removed, so the read model no longer holds it.
   * `stopAsked`: the latest Turn's `interruptRequestedAt` is set; it stays on the ended Turn.
   * `stuck`: its `interruptUnconfirmedAt` is set: while working, the Turn didn't stop.
   * `unseen`: Unseen (ADR 0140): a Turn ended since a Client last saw it. Not a Session State.
   */
  type SessionView = {
    turn: str,
    owner: OwnerStamp,
    autonomous: bool,
    state: str,
    pending: Set[str],
    requested: List[str],
    turns: int,
    archivedSinceTurn: bool,
    accepted: int,
    removed: bool,
    stopAsked: bool,
    stuck: bool,
    unseen: bool,
  }

  type Decision = Accept(List[EventKind]) | Refuse

  // ── State ─────────────────────────────────────────────────────────────────

  // Durable: the SQLite database.
  var log: List[Event]
  var receipts: str -> Receipt
  // Daemon memory: lost on a crash.
  var up: bool
  var queue: List[Work]
  var toPublish: List[Event]
  var toSettle: List[Settlement]
  var toReact: Set[str]
  var reactor: Set[str]
  var harness: Set[str]
  var subs: FeedKey -> Sub
  // Clients: outlive the Daemon.
  var conns: str -> Conn
  var feeds: FeedKey -> Feed
  var sentBy: str -> str // command id -> the Client that uses it ("" unused)
  var sentCmd: str -> Command
  var answers: str -> List[Outcome]
  // Ghost variables for the properties.
  var lastRestart: int
  var crashes: int

  // ── The read model (model.ts `project`) ───────────────────────────────────

  pure val emptyView: SessionView =
    {
      turn: "none", owner: MissingStamp, autonomous: false, state: "dormant", pending: Set(), requested: [], turns: 0,
      archivedSinceTurn: false, accepted: 0, removed: false, stopAsked: false, stuck: false,
      unseen: false,
    }

  pure def applyEvent(v: SessionView, e: Event): SessionView =
    match e.kind {
      | TurnStarted(start) =>
        { ...v, turn: "working", owner: start.owner, autonomous: if (start.continued) v.autonomous else e.cmd == "", turns: if (start.continued) v.turns else v.turns + 1, archivedSinceTurn: false, stopAsked: false, stuck: false }
      | UserTurnStarted => { ...v, turn: "working", owner: Standalone, autonomous: false, turns: v.turns + 1, archivedSinceTurn: false, stopAsked: false, stuck: false }
      | TurnEnded(status) => { ...v, turn: status, archivedSinceTurn: false, unseen: true }
      | InterruptRequested => { ...v, stopAsked: true }
      | InterruptUnconfirmed => { ...v, stuck: true }
      | ItemCompleted(turn) =>
        if (LATE_ITEM_REOPENS_TURN and turn == v.turns and v.turn != "working")
          { ...v, turn: "working", state: "working" }
        else v
      | StateChanged(state) =>
        { ...v, state: state, archivedSinceTurn: v.archivedSinceTurn or state == "archived" }
      | ApprovalRequested(r) =>
        { ...v, pending: v.pending.union(Set(r)), requested: v.requested.append(r) }
      | ApprovalResolved(x) => { ...v, pending: v.pending.exclude(Set(x.req)) }
      | ApprovalWithdrawn(x) => { ...v, pending: v.pending.exclude(Set(x.req)) }
      | TurnsAccepted(n) => { ...v, accepted: n }
      | ReviewRecorded => v
      | WorkspaceRemoved => { ...v, removed: true }
      | SeenChanged => { ...v, unseen: false }
    }

  /** A session's view; a `WorkspaceRemoved` (a host event) purges every session. */
  pure def viewOf(events: List[Event], s: str): SessionView =
    events.foldl(emptyView, (v, e) =>
      if (e.session == s or e.kind == WorkspaceRemoved) applyEvent(v, e) else v)

  pure def inStream(e: Event, st: str): bool =
    if (st != HOST) e.session == st
    else match e.kind {
      | ItemCompleted(_) => false
      | ReviewRecorded => false
      | _ => true
    }

  pure def streamSeqs(events: List[Event], st: str): List[int] =
    events.foldl([], (acc, e) => if (inStream(e, st)) acc.append(e.seq) else acc)

  /** Turn number `turn` of the session is the Turn in flight. */
  pure def inFlight(v: SessionView, turn: int): bool =
    v.turn == "working" and v.turns == turn

  // ── The decider (engine/session.ts: commands and Harness events) ─────────

  pure def acceptsNativeTurn(v: SessionView): bool =
    (v.state == "idle" or v.state == "limited") and v.turn != "working"

  // The core stream scenarios are non-worker Sessions; worker-admission varies the same commit-time guard.
  pure def nativeStartEvents(v: SessionView, turn: int, capacity: NativeCapacity): List[EventKind] =
    if (not(acceptsNativeTurn(v)) or turn != v.turns + 1 or capacity == Unavailable) []
    else if (v.state == "limited" and not(adoptsFromLimit(v.owner, capacity))) []
    else {
      val owner = match capacity { | Pinned(id) => AttemptStamp(id) | _ => Standalone }
      [TurnStarted({ continued: false, owner: owner }), StateChanged("working")]
    }

  /**
   * `takesTurn`: no Turn in flight, Idle, Dormant, Failed or Limited,
   * or Needs You with nothing pending (after a restart).
   */
  pure def acceptsTurn(v: SessionView): bool =
    v.turn != "working" and v.state != "working" and v.state != "archived"
      and (v.state != "needs-you" or v.pending.size() == 0)

  /**
   * The last pending request closes: back to Working, only with a Turn in
   * flight (finding 3; before its fix, whatever the Turn).
   */
  pure def backToWork(v: SessionView, r: str): List[EventKind] =
    if (v.pending == Set(r) and v.state == "needs-you" and (RECORDS_LATE_REQUESTS or v.turn == "working"))
      [StateChanged("working")]
    else []

  pure def decideClient(v: SessionView, cmd: Command, client: str): Decision =
    match cmd {
      | SendTurn(_) =>
        if (v.state == "working" and v.autonomous) Accept([])
        else if (acceptsTurn(v)) Accept([sessionStart(false), StateChanged("working")]) else Refuse
      | Continue(_) =>
        // An accepted Interrupted Turn stays closed (finding 4).
        if (v.turn == "interrupted" and acceptsTurn(v) and (CONTINUES_ACCEPTED or v.accepted < v.turns))
          Accept([TurnStarted({ continued: true, owner: v.owner }), StateChanged("working")])
        else Refuse
      | Retry(_) =>
        // A new Turn with the Failed Turn's prompt.
        if (v.turn == "failed" and acceptsTurn(v))
          Accept([sessionStart(false), StateChanged("working")])
        else Refuse
      | Respond(x) =>
        // First answer wins: a request no longer pending is rejected.
        if ((CORE_MUTANT == "answerWithoutPending" or v.pending.contains(x.req))
          and (x.req != "memory" or (client == "mac" and v.turn == "working" and not(v.stopAsked))))
          Accept([ApprovalResolved({ req: x.req, by: client })].concat(backToWork(v, x.req)))
        else Refuse
      | Archive(_) =>
        // Refused with a Turn in flight, in every state; anything still pending is withdrawn.
        if (v.state == "archived" or (v.turn == "working" and not(ARCHIVE_IGNORES_TURN))) Refuse
        else if (ARCHIVE_IGNORES_TURN) Accept([StateChanged("archived")])
        else Accept(withdrawAll(v, "daemon").concat([StateChanged("archived")]))
      | Unarchive(_) =>
        if (v.state == "archived") Accept([StateChanged("dormant")]) else Refuse
      | AcceptTurns(x) =>
        // A contiguous prefix, only between Turns, never backwards; the same Turn again records nothing.
        if (v.turn == "working" or v.state == "archived" or x.through < 1 or x.through > v.turns
          or x.through < v.accepted) Refuse
        else if (x.through == v.accepted) Accept([])
        else Accept([TurnsAccepted(x.through)])
      | RecordVerdict => Accept([ReviewRecorded])
      | RemoveWorkspace => Refuse // decided by `decideRemoval`, against every session
      | Interrupt(_) =>
        // Recorded once for the Turn in flight; again while it is pending, nothing.
        if (v.turn != "working") Refuse
        else if (v.stopAsked) Accept([])
        else Accept([InterruptRequested])
      | InterruptTurn(x) =>
        // The same Stop, refused unless the Turn it names is the one in flight (ENG-1685).
        if (not(inFlight(v, x.turn))) Refuse
        else if (v.stopAsked) Accept([])
        else Accept([InterruptRequested])
      | ForceStop(_) =>
        // Only for a Turn that didn't stop. It records nothing: its reactor restarts the server.
        if (v.turn == "working" and v.stuck) Accept([]) else Refuse
      | MarkSeen(_) =>
        // In any state; seeing a session already seen commits nothing.
        if (v.unseen or UNSEEN == "recommits") Accept([SeenChanged]) else Accept([])
    }

  /** `removeWorkspace` in decider.ts: only once, and only with every session Archived. */
  pure def decideRemoval(events: List[Event]): Decision =
    if (SESSIONS.forall(s => viewOf(events, s).state == "archived" and not(viewOf(events, s).removed)))
      Accept([WorkspaceRemoved])
    else Refuse

  /** A purged session is not in the model, so every command for it is NotFound. */
  pure def decideCommand(events: List[Event], cmd: Command, client: str): Decision =
    match cmd {
      | RemoveWorkspace => decideRemoval(events)
      | RecordVerdict => decideClient(viewOf(events, ""), cmd, client)
      | _ =>
        val v = viewOf(events, sessionOfCmd(cmd))
        if (v.removed) Refuse else decideClient(v, cmd, client)
    }

  pure def withdrawAll(v: SessionView, by: str): List[EventKind] =
    v.requested.foldl([], (l, r) =>
      if (v.pending.contains(r)) l.append(ApprovalWithdrawn({ req: r, by: by })) else l)

  pure def endStoppedTurn(v: SessionView): List[EventKind] =
    withdrawAll(v, "daemon").concat([TurnEnded("interrupted")]).concat(
      if (v.state == "archived") [] else [StateChanged("dormant")]
    )

  /**
   * A Harness report about Turn `turn`, decided against the session's view:
   * requests and Turn ends count only for the Turn in flight. Archived records a Turn's end without leaving Archived and
   * ignores requests.
   */
  pure def decideHarness(v: SessionView, ev: HarnessEvent, turn: int): List[EventKind] =
    match ev {
      | HRequest(r) =>
        if (v.state == "archived" or not(RECORDS_LATE_REQUESTS or inFlight(v, turn)) or (r == "memory" and v.stopAsked)) []
        else
          [ApprovalRequested(r)].concat(
            if (v.state != "needs-you") [StateChanged("needs-you")] else []
          )
      | HWithdraw(r) =>
        if (v.pending.contains(r))
          [ApprovalWithdrawn({ req: r, by: "harness" })].concat(backToWork(v, r))
        else []
      | HExpire(r) =>
        if (v.pending.contains(r))
          [ApprovalWithdrawn({ req: r, by: "daemon" })].concat(backToWork(v, r))
        else []
      | HTurnStarted => nativeStartEvents(v, turn, NoAssignment)
      | HUserTurnStarted =>
        if (acceptsTurn(v) and turn == v.turns + 1)
          [UserTurnStarted, StateChanged("working")]
        else []
      | HItem => [ItemCompleted(turn)]
      | HInputRefused => [ItemCompleted(turn)]
      | HTurnEnded =>
        if (inFlight(v, turn))
          withdrawAll(v, "harness").concat([TurnEnded("completed")]).concat(
            if (v.state == "archived") [] else [StateChanged("idle")]
          )
        else []
      | HTurnFailed =>
        if (inFlight(v, turn))
          withdrawAll(v, "harness").concat([TurnEnded("failed")]).concat(
            if (v.state == "archived") [] else [StateChanged("failed")]
          )
        else []
      | HTurnLimited =>
        // Archived keeps the Harness's own word, as for any Turn that ends there.
        if (not(inFlight(v, turn))) []
        else if (v.state == "archived") withdrawAll(v, "harness").concat([TurnEnded("failed")])
        else withdrawAll(v, "harness").concat([
          TurnEnded("interrupted"), StateChanged(if (v.stopAsked) "idle" else "limited"),
        ])
      | HTurnInterrupted =>
        if (inFlight(v, turn))
          withdrawAll(v, "harness").concat([TurnEnded("interrupted")]).concat(
            if (v.state == "archived") [] else [StateChanged("idle")]
          )
        else []
      | HStopUnattended =>
        if (inFlight(v, turn) and v.stopAsked and not(v.stuck)) endStoppedTurn(v) else []
      | HStopUnattendedAttached =>
        if (inFlight(v, turn) and v.stopAsked and not(v.stuck))
          withdrawAll(v, "daemon").concat([TurnEnded("interrupted")]).concat(
            if (v.state == "archived") [] else [StateChanged("idle")]
          )
        else []
      | HStopExpired =>
        // Only the Turn the Stop was for, still in flight: one that ended meanwhile is left alone.
        if (inFlight(v, turn) and v.stopAsked and not(v.stuck)) endStoppedTurn(v) else []
      | HStopStuck =>
        // The Turn stays in flight with its Harness: nothing ends, so nothing new starts.
        if (inFlight(v, turn) and v.stopAsked and not(v.stuck)) [InterruptUnconfirmed] else []
      | HStopForced =>
        // The server was restarted under it: now the work is over, and the Turn ends.
        if (inFlight(v, turn) and v.stuck) endStoppedTurn(v) else []
      | HStopForceFailed =>
        // The server is still up: the Turn stays in flight and gains only an Error item.
        if (inFlight(v, turn) and v.stuck) [ItemCompleted(turn)] else []
      // Its Harness went with the server, as with the Daemon: the recovery rule (`forceStop`).
      | HServerLost => recovery(v, true)
      | HCrashed =>
        if (v.turn == "working")
          withdrawAll(v, "harness").concat([TurnEnded("failed")]).concat(
            if (v.state == "archived") [] else [StateChanged("failed")]
          )
        // No Turn failed: the last one gains the Notice, and the next message starts the Harness.
        else if (v.state == "idle")
          (if (v.turns > 0) [ItemCompleted(v.turns)] else []).concat([StateChanged("dormant")])
        else []
    }

  pure def sessionOfCmd(cmd: Command): str =
    match cmd {
      | SendTurn(s) => s
      | Continue(s) => s
      | Retry(s) => s
      | Respond(x) => x.session
      | Archive(s) => s
      | Unarchive(s) => s
      | AcceptTurns(x) => x.session
      | RecordVerdict => ""
      | RemoveWorkspace => HOST
      | Interrupt(s) => s
      | InterruptTurn(x) => x.session
      | ForceStop(s) => s
      | MarkSeen(s) => s
    }

  /** Commands whose reactor then runs: a Turn opens the Harness, Archive stops it. */
  pure def reacts(cmd: Command): bool =
    match cmd {
      | SendTurn(_) => true
      | Continue(_) => true
      | Retry(_) => true
      | Respond(_) => false
      | Archive(_) => true
      | Unarchive(_) => false
      | AcceptTurns(_) => false
      | RecordVerdict => false
      | RemoveWorkspace => false
      | Interrupt(_) => false
      | InterruptTurn(_) => false
      | ForceStop(_) => false
      | MarkSeen(_) => false
    }

  /** Append `kinds` to `events` with the next sequences (gapless by construction). */
  pure def appendEvents(events: List[Event], s: str, cmd: str, kinds: List[EventKind]): List[Event] =
    kinds.foldl(events, (acc, k) =>
      acc.append({ seq: acc.length() + 1, session: s, cmd: cmd, kind: k }))

  /**
   * The recovery rule (session.ts `recover`) for one session. An Archived
   * session stays Archived; one an older log left with a Turn in flight has it
   * Interrupted and its requests withdrawn (unreachable once Archive refuses a
   * Turn in flight, but modelled as the code does it).
   */
  pure def recoverSession(events: List[Event], s: str): List[Event] =
    appendEvents(events, s, "", recovery(viewOf(events, s), CORE_MUTANT != "noRestartWithdrawal"))

  /** What the recovery rule records for a session seen as `v`. */
  pure def recovery(v: SessionView, withdraw: bool): List[EventKind] = {
    val withdrawals = if (withdraw) withdrawAll(v, "daemon") else []
    if (v.state == "dormant" or v.removed) []
    else if (v.state == "archived")
      (if (v.turn == "working") [TurnEnded("interrupted")] else []).concat(withdrawals)
    else {
      val interrupted = if (v.turn == "working") [TurnEnded("interrupted")] else []
      val closing =
        if (v.turn == "working") [StateChanged("needs-you")]
        else if (v.state == "failed" or v.state == "limited"
          or (v.state == "needs-you" and v.turn == "interrupted")) []
        else [StateChanged("dormant")]
      interrupted.concat(withdrawals).concat(closing)
    }
  }

  // ── One group commit (EventStore.ts `runBatch`) ───────────────────────────

  type BatchAcc = {
    events: List[Event],
    receipts: str -> Receipt,
    settle: List[Settlement],
    react: Set[str],
  }

  pure def decideOne(acc: BatchAcc, w: Work, durableReceipts: str -> Receipt): BatchAcc =
    match w {
      | ClientCmd(c) =>
        val knownReceipts = if (CORE_MUTANT == "noBatchReceipts") durableReceipts else acc.receipts
        match knownReceipts.get(c.id) {
          | Applied(n) => { ...acc, settle: acc.settle.append({ id: c.id, outcome: Dup(n) }) }
          | Refused => { ...acc, settle: acc.settle.append({ id: c.id, outcome: Rejected }) }
          | NoReceipt =>
            val s = sessionOfCmd(c.cmd)
            match decideCommand(acc.events, c.cmd, c.client) {
              | Refuse => {
                ...acc,
                receipts: acc.receipts.set(c.id, Refused),
                settle: acc.settle.append({ id: c.id, outcome: Rejected }),
              }
              | Accept(kinds) =>
                val events = appendEvents(acc.events, s, c.id, kinds)
                // A command that records nothing is acknowledged with no sequence (0).
                val written = if (kinds.length() == 0) 0 else events.length()
                {
                  events: events,
                  receipts: acc.receipts.set(c.id, Applied(written)),
                  settle: acc.settle.append({ id: c.id, outcome: Ok(written) }),
                  react: if (reacts(c.cmd)) acc.react.union(Set(s)) else acc.react,
                }
            }
        }
      | HarnessEv(h) =>
        val v = viewOf(acc.events, h.session)
        // A late report about a purged session finds no session to record it in.
        val kinds = if (v.removed) [] else decideHarness(v, h.ev, h.turn)
        {
          ...acc,
          events: appendEvents(acc.events, h.session, "", kinds),
          // The expiry's `stopHarness` effect runs once its events are committed.
          react: if ((h.ev == HStopExpired or h.ev == HStopForced) and kinds.length() > 0) acc.react.union(Set(h.session)) else acc.react,
        }
    }

  // ── Client feeds (resume.ts `handle`) ─────────────────────────────────────

  pure def gapless(st: str): bool = HOST_FEED_GAPLESS and st == HOST

  type Handled = { feed: Feed, reopen: bool }

  pure def handle(f: Feed, it: Item, st: str, events: List[Event]): Handled =
    match it {
      | Snap(cut) =>
        val seen = streamSeqs(events, st).select(x => x <= cut)
        { feed: { ...f, last: cut, seen: seen, synchronized: false, base: true, fresh: false }, reopen: false }
      | Sync(_) => { feed: { ...f, synchronized: true }, reopen: false }
      | Ev(seq) =>
        if (CORE_MUTANT != "noFeedDedupe" and f.last != NONE and seq <= f.last) { feed: f, reopen: false }
        else if (gapless(st) and f.last != NONE and seq != f.last + 1) { feed: { ...f, synchronized: false }, reopen: true }
        else { feed: { ...f, last: seq, seen: f.seen.append(seq) }, reopen: false }
    }

  // ── Initial state ─────────────────────────────────────────────────────────

  pure val FEED_KEYS: Set[FeedKey] = tuples(CLIENTS, STREAMS)
  pure val closedSub: Sub =
    { phase: "closed", after: NONE, cut: 0, pre: [], buf: [], dropped: false, epoch: 0 }
  pure val emptyFeed: Feed =
    { last: NONE, seen: [], synchronized: false, failed: false, base: false, fresh: false, minEpoch: 0 }
  /** Connection epochs a Client may reach: bounds the state space. */
  pure val MAX_EPOCH = 3

  action init = all {
    log' = [],
    receipts' = CMD_IDS.mapBy(_ => NoReceipt),
    up' = true,
    queue' = [],
    toPublish' = [],
    toSettle' = [],
    toReact' = Set(),
    reactor' = Set(),
    harness' = Set(),
    subs' = FEED_KEYS.mapBy(_ => closedSub),
    conns' = CLIENTS.mapBy(_ => { epoch: 1, live: true }),
    feeds' = FEED_KEYS.mapBy(_ => emptyFeed),
    sentBy' = CMD_IDS.mapBy(_ => ""),
    sentCmd' = CMD_IDS.mapBy(_ => SendTurn(SESSION_LIST[0])),
    answers' = CMD_IDS.mapBy(_ => []),
    lastRestart' = 0,
    crashes' = 0,
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  action unchangedClients = all {
    conns' = conns, feeds' = feeds, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
  }
  action unchangedGhosts = all { lastRestart' = lastRestart, crashes' = crashes }

  /** A Client sends a command under a fresh id (`dispatch`). */
  action clientSends(c: str, id: str, cmd: Command): bool = all {
    up,
    sentBy.get(id) == "",
    queue.length() < MAX_QUEUE,
    log.length() < MAX_LOG,
    queue' = queue.append(ClientCmd({ id: id, client: c, cmd: cmd })),
    sentBy' = sentBy.set(id, c),
    sentCmd' = sentCmd.set(id, cmd),
    conns' = conns, feeds' = feeds, answers' = answers,
    log' = log, receipts' = receipts, up' = up, toPublish' = toPublish, toSettle' = toSettle,
    toReact' = toReact, reactor' = reactor, harness' = harness, subs' = subs,
    unchangedGhosts,
  }

  /** The same command again under the same id: a retry after a lost answer, or a duplicate. */
  action clientRetries(id: str): bool = all {
    up,
    sentBy.get(id) != "",
    queue.length() < MAX_QUEUE,
    queue' = queue.append(ClientCmd({ id: id, client: sentBy.get(id), cmd: sentCmd.get(id) })),
    unchangedClients,
    log' = log, receipts' = receipts, up' = up, toPublish' = toPublish, toSettle' = toSettle,
    toReact' = toReact, reactor' = reactor, harness' = harness, subs' = subs,
    unchangedGhosts,
  }

  pure def queuedRequest(q: List[Work], r: str): bool =
    q.indices().exists(i => match q[i] {
      | HarnessEv(h) => h.ev == HRequest(r)
      | _ => false
    })

  /** A report that settles who holds the Harness is queued: the session's reactor waits for it. */
  pure def queuedHarnessEnd(q: List[Work], s: str): bool =
    q.indices().exists(i => match q[i] {
      | HarnessEv(h) => h.session == s and Set(HStopUnattended, HStopUnattendedAttached, HCrashed).contains(h.ev)
      | _ => false
    })

  /** The random walk uses the latest Turn; trace replay passes an item's actual Turn. */
  action harnessReports(s: str, ev: HarnessEvent): bool =
    harnessReportsFor(s, ev, viewOf(log, s).turns + (if (ev == HTurnStarted or ev == HUserTurnStarted) 1 else 0))

  /** A live Harness can finish an item for an already-ended Turn; the item keeps that Turn's number. */
  action harnessReportsFor(s: str, ev: HarnessEvent, turn: int): bool = all {
    up,
    harness.contains(s) or ev == HInputRefused or ev == HStopUnattended,
    queue.length() < MAX_QUEUE,
    log.length() < MAX_LOG,
    val v = viewOf(log, s)
    match ev {
      | HRequest(r) => all {
        v.turns > 0,
        REQUEST_SESSION.get(r) == s,
        not(v.requested.indices().exists(i => v.requested[i] == r)),
        not(queuedRequest(queue, r)),
      }
      | HWithdraw(r) => v.pending.contains(r)
      | HExpire(r) => v.pending.contains(r)
      | HTurnStarted => acceptsNativeTurn(v)
      | HUserTurnStarted => acceptsTurn(v)
      | HItem => 0 < turn and turn <= v.turns
      | HInputRefused => 0 < turn and turn <= v.turns
      | HTurnEnded => v.turn == "working"
      | HTurnFailed => v.turn == "working"
      | HTurnLimited => v.turn == "working"
      | HTurnInterrupted => v.turn == "working" and v.stopAsked
      | HStopUnattended => v.turn == "working" and v.stopAsked and not(v.stuck)
      | HStopUnattendedAttached => v.turn == "working" and v.stopAsked and not(v.stuck)
      // The grace is taken once per Stop; after it, only the Harness or a forced Stop ends the Turn.
      | HStopExpired => v.turn == "working" and v.stopAsked and not(v.stuck)
      | HStopStuck => v.turn == "working" and v.stopAsked and not(v.stuck)
      | HStopForced => v.turn == "working" and v.stuck
      | HStopForceFailed => v.turn == "working" and v.stuck
      | HServerLost => true
      | HCrashed => v.turn == "working" or v.state == "idle"
    },
    queue' = queue.append(HarnessEv({ session: s, ev: ev, turn: turn })),
    unchangedClients,
    log' = log, receipts' = receipts, up' = up, toPublish' = toPublish, toSettle' = toSettle,
    // A cancelled new open or reconnect can leave no Harness attached when its Turn ends; a crash leaves none.
    harness' = if (ev == HStopUnattended or ev == HCrashed) harness.exclude(Set(s)) else harness,
    toReact' = toReact, reactor' = reactor, subs' = subs,
    unchangedGhosts,
  }

  /**
   * The drain takes everything queued as one batch, decides each against the
   * model the ones before it produced, and writes it all in one transaction.
   * Subscribers and callers hear of it only in `publishBatch`.
   */
  action commitBatch = all {
    up,
    queue.length() > 0,
    toPublish.length() == 0,
    toSettle.length() == 0,
    val result = queue.foldl(
      { events: log, receipts: receipts, settle: [], react: Set() },
      (acc, w) => decideOne(acc, w, receipts)
    )
    val committed = result.events.slice(log.length(), result.events.length())
    all {
      log' = result.events,
      receipts' = result.receipts,
      toPublish' = committed,
      toSettle' = result.settle,
      toReact' = result.react,
      harness' = committed.foldl(harness, (live, e) =>
        if (e.kind == StateChanged("dormant")) live.exclude(Set(e.session)) else live)
    },
    queue' = [],
    unchangedClients,
    up' = up, reactor' = reactor, subs' = subs,
    unchangedGhosts,
  }

  pure def offer(sub: Sub, events: List[Event], st: str): Sub =
    events.foldl(sub, (acc, e) =>
      if (acc.phase == "closed" or acc.dropped or not(inStream(e, st))) acc
      else if (acc.buf.length() < CAPACITY) { ...acc, buf: acc.buf.append(e.seq) }
      else if (CORE_MUTANT == "subscriberSkips") acc
      else { ...acc, dropped: true })

  /** After the transaction: publish to the live hub, settle every caller (the ack), fork reactors. */
  action publishBatch = all {
    up,
    toPublish.length() > 0 or toSettle.length() > 0 or toReact.size() > 0,
    subs' = FEED_KEYS.mapBy(k => offer(subs.get(k), toPublish, k._2)),
    answers' = toSettle.foldl(answers, (a, st) => a.setBy(st.id, l => l.append(st.outcome))),
    reactor' = reactor.union(toReact),
    toPublish' = [],
    toSettle' = [],
    toReact' = Set(),
    conns' = conns, feeds' = feeds, sentBy' = sentBy, sentCmd' = sentCmd,
    log' = log, receipts' = receipts, up' = up, queue' = queue, harness' = harness,
    unchangedGhosts,
  }

  /**
   * The reactor of a SendTurn / Continue / Retry opens the Harness (`runTurn`), if the
   * Turn is still in flight; Archive's stops it (`stopHarness`), and an expired Stop's
   * finishes cleanup after Dormant. Reactions are serialized per session.
   */
  action reactorRuns(s: str): bool = all {
    up,
    reactor.contains(s),
    not(queuedHarnessEnd(queue, s)),
    reactor' = reactor.exclude(Set(s)),
    val v = viewOf(log, s)
    harness' =
      if (v.state == "archived" or (INTERRUPTS and v.state == "dormant")) harness.exclude(Set(s))
      else if (v.turn == "working") harness.union(Set(s))
      else harness,
    unchangedClients,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, subs' = subs,
    unchangedGhosts,
  }

  /** A feed may (re)open its stream: it is closed, has not failed, and its connection is up. */
  def canSubscribe(c: str, st: str): bool = all {
    up,
    subs.get((c, st)).phase == "closed",
    not(feeds.get((c, st)).failed),
    conns.get(c).live,
    conns.get(c).epoch >= feeds.get((c, st)).minEpoch,
  }

  /** The cursor a feed opens from (`resumeFrom`): none until it holds a Snapshot (ENG-1479). */
  pure def resumeFrom(f: Feed): int =
    if (FEED_DEFECT == "freshOnce") (if (f.fresh) NONE else f.last)
    else if (f.base) f.last
    else NONE

  /** A stream is served on the Client's live connection, the one it was opened on. */
  def onLiveConn(c: str, sub: Sub): bool = conns.get(c).live and sub.epoch == conns.get(c).epoch

  /** A feed opens its stream: `store.subscribe` first (the hub subscriber)… */
  action subscribe(c: str, st: str): bool = all {
    canSubscribe(c, st),
    val f = feeds.get((c, st))
    all {
      subs' = subs.set((c, st), { ...closedSub, phase: "registered", after: resumeFrom(f), epoch: conns.get(c).epoch }),
      // The mutant consumes its fresh-Snapshot request when it opens.
      feeds' = feeds.set((c, st), { ...f, fresh: false }),
    },
    conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /** …then the model's sequence as the cut, and a snapshot or a replay of `(after, cut]`. */
  action readCut(c: str, st: str): bool = all {
    up,
    val sub = subs.get((c, st))
    val cut = log.length()
    val replay =
      if (sub.after == NONE or sub.after > cut) [Snap(cut)]
      else streamSeqs(log, st).select(x => x > sub.after and x <= cut).foldl([], (l, x) => l.append(Ev(x)))
    all {
      sub.phase == "registered",
      onLiveConn(c, sub),
      subs' = subs.set((c, st), { ...sub, phase: "open", cut: cut, pre: replay.append(Sync(cut)) }),
    },
    unchangedClients,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /** The Client receives the next item of an open stream; live events at or below the cut are skipped. */
  action deliver(c: str, st: str): bool = all {
    up,
    val k = (c, st)
    val sub = subs.get(k)
    val fromHead = sub.pre.length() > 0
    all {
      sub.phase == "open",
      onLiveConn(c, sub),
      fromHead or sub.buf.length() > 0,
      if (fromHead) {
        val h = handle(feeds.get(k), sub.pre.head(), st, log)
        all {
          feeds' = feeds.set(k, h.feed),
          subs' = subs.set(k, if (h.reopen) closedSub else { ...sub, pre: sub.pre.tail() }),
        }
      } else {
        val seq = sub.buf.head()
        if (CORE_MUTANT == "noFeedDedupe" or seq > sub.cut) {
          val h = handle(feeds.get(k), Ev(seq), st, log)
          all {
            feeds' = feeds.set(k, h.feed),
            subs' = subs.set(k, if (h.reopen) closedSub else { ...sub, buf: sub.buf.tail() }),
          }
        } else all {
          feeds' = feeds,
          subs' = subs.set(k, { ...sub, buf: sub.buf.tail() }),
        }
      },
    },
    conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  action closeUpstream(c: str, st: str): bool = all {
    val k = (c, st)
    all {
      subs' = subs.set(k, closedSub),
      feeds' = feeds.set(k, { ...feeds.get(k), synchronized: false }),
    },
    conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /** A dropped subscriber's stream ends once drained; the feed reopens it later. */
  action streamEnds(c: str, st: str): bool = all {
    up,
    val sub = subs.get((c, st))
    all { sub.phase == "open", onLiveConn(c, sub), sub.dropped, sub.pre.length() == 0, sub.buf.length() == 0 },
    closeUpstream(c, st),
  }

  /** The last local subscriber leaves. Scenario-only; the random walk keeps local subscribers. */
  action feedGoesIdle(c: str, st: str): bool = all {
    subs.get((c, st)).phase == "open",
    closeUpstream(c, st),
  }

  /**
   * An open stream's upstream dies (a defect, not a disconnect): the feed fails for its
   * subscribers and stays closed. In finding 5 the pump ends and the feed is left open, silent.
   */
  action upstreamDefect(c: str, st: str): bool = all {
    up,
    FEED_DEFECT != "none",
    val k = (c, st)
    all {
      subs.get(k).phase == "open",
      // At most one failed feed at a time, so the others keep exercising drops and resumes.
      FEED_KEYS.forall(o => not(feeds.get(o).failed) and subs.get(o).phase != "frozen"),
      if (FEED_DEFECT == "freezes") all {
        subs' = subs.set(k, { ...subs.get(k), phase: "frozen" }),
        feeds' = feeds.set(k, { ...feeds.get(k), synchronized: false }),
      } else all {
        subs' = subs.set(k, closedSub),
        feeds' = feeds.set(k, { ...feeds.get(k), synchronized: false, failed: true }),
      },
    },
    conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /**
   * A stream's upstream ends interrupted: its connection's scope closed, which ends every stream
   * of that Client on it. A disconnect, so each feed waits for the next connection epoch, then
   * resubscribes (ENG-1479); it never fails the feed.
   */
  action upstreamInterrupted(c: str, st: str): bool = all {
    up,
    FEED_DEFECT != "none",
    val conn = conns.get(c)
    val onConn = STREAMS.filter(o => {
      val sub = subs.get((c, o))
      (sub.phase == "registered" or sub.phase == "open") and sub.epoch == conn.epoch
    })
    all {
      conn.live,
      conn.epoch < MAX_EPOCH,
      onConn.contains(st),
      subs' = FEED_KEYS.mapBy(k => if (k._1 == c and onConn.contains(k._2)) closedSub else subs.get(k)),
      feeds' = FEED_KEYS.mapBy(k =>
        if (k._1 == c and onConn.contains(k._2))
          { ...feeds.get(k), synchronized: false, minEpoch: conn.epoch + 1 }
        else feeds.get(k)),
      conns' = conns.set(c, { ...conn, live: false }),
    },
    sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /**
   * A new local subscriber restarts a failed feed: it starts empty, with nothing from
   * before the failure, so its stream opens with a Snapshot (ENG-1479).
   */
  action feedRestarts(c: str, st: str): bool = all {
    FEED_DEFECT == "fails",
    val k = (c, st)
    all {
      feeds.get(k).failed,
      subs.get(k).phase == "closed",
      feeds' = feeds.set(k, emptyFeed),
    },
    subs' = subs, conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /**
   * The feed's cache overflows (`maxCachedEvents`): it drops its Snapshot and events and reopens
   * the stream on the same connection, asking for a fresh Snapshot (ENG-1479).
   */
  action cacheOverflows(c: str, st: str): bool = all {
    up,
    FEED_DEFECT != "none",
    val k = (c, st)
    val sub = subs.get(k)
    val f = feeds.get(k)
    all {
      sub.phase == "open",
      onLiveConn(c, sub),
      f.base,
      subs' = subs.set(k, closedSub),
      feeds' = feeds.set(k, { ...f, synchronized: false, base: false, fresh: true, minEpoch: sub.epoch }),
    },
    conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /** The Client reconnects (`HostConnection`): the next connection epoch is up. */
  action reconnect(c: str): bool = all {
    FEED_DEFECT != "none",
    not(conns.get(c).live),
    conns' = conns.set(c, { epoch: conns.get(c).epoch + 1, live: true }),
    subs' = subs, feeds' = feeds, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts, up' = up, queue' = queue, toPublish' = toPublish,
    toSettle' = toSettle, toReact' = toReact, reactor' = reactor, harness' = harness,
    unchangedGhosts,
  }

  /** The Daemon dies at any point: memory, Harnesses and connections go; the database stays. */
  action crash = all {
    up,
    crashes < MAX_CRASHES,
    up' = false,
    queue' = [],
    toPublish' = [],
    toSettle' = [],
    toReact' = Set(),
    reactor' = Set(),
    harness' = Set(),
    subs' = FEED_KEYS.mapBy(_ => closedSub),
    crashes' = crashes + 1,
    lastRestart' = lastRestart,
    feeds' = FEED_KEYS.mapBy(k => { ...feeds.get(k), synchronized: false }),
    conns' = conns, sentBy' = sentBy, sentCmd' = sentCmd, answers' = answers,
    log' = log, receipts' = receipts,
  }

  /**
   * Start: load the model from the log and apply the recovery rule to each
   * session, in `order`, before serving anything. (The engine visits sessions
   * in the order the read model loads them; the order changes nothing else.)
   */
  action restartIn(order: List[str]): bool = all {
    not(up),
    val recovered = order.foldl(log, (events, s) => recoverSession(events, s))
    all { log' = recovered, lastRestart' = recovered.length() },
    up' = true,
    crashes' = crashes,
    unchangedClients,
    receipts' = receipts, queue' = queue, toPublish' = toPublish, toSettle' = toSettle,
    toReact' = toReact, reactor' = reactor, harness' = harness, subs' = subs,
  }

  action restart = restartIn(SESSION_LIST)

  pure val COMMANDS: Set[Command] =
    SESSIONS.map(s => SendTurn(s))
      .union(SESSIONS.map(s => Continue(s)))
      .union(SESSIONS.map(s => Retry(s)))
      .union(REQUESTS.map(r => Respond({ session: REQUEST_SESSION.get(r), req: r })))
      .union(SESSIONS.map(s => Archive(s)))
      .union(SESSIONS.map(s => Unarchive(s)))
      .union(if (REVIEW_COMMANDS) REVIEW_COMMAND_SET else Set())
      .union(if (WORKSPACE_REMOVAL) Set(RemoveWorkspace) else Set())
      .union(if (INTERRUPTS) SESSIONS.map(s => Interrupt(s)).union(SESSIONS.map(s => ForceStop(s)))
        .union(tuples(SESSIONS, Set(1, 2)).map(((s, n)) => InterruptTurn({ session: s, turn: n }))) else Set())
      .union(if (UNSEEN != "off") SESSIONS.map(s => MarkSeen(s)) else Set())

  pure val REVIEW_COMMAND_SET: Set[Command] =
    Set(1, 2).map(n => AcceptTurns({ session: SESSION_LIST[0], through: n })).union(Set(RecordVerdict))

  pure val HARNESS_EVENTS: Set[HarnessEvent] =
    REQUESTS.map(r => HRequest(r)).union(REQUESTS.map(r => HWithdraw(r))).union(REQUESTS.map(r => HExpire(r)))
      .union(Set(HItem, HTurnStarted, HUserTurnStarted, HTurnEnded, HTurnFailed))
      .union(if (USAGE_LIMITS) Set(HTurnLimited) else Set())
      .union(if (INTERRUPTS) Set(HTurnInterrupted, HStopExpired, HStopStuck, HStopForced, HStopForceFailed, HServerLost) else Set())

  action step = any {
    nondet c = CLIENTS.oneOf()
    nondet id = CMD_IDS.oneOf()
    nondet cmd = COMMANDS.oneOf()
    clientSends(c, id, cmd),
    // Keep approval races covered as new Harness event kinds widen the random choices.
    nondet c = CLIENTS.oneOf()
    nondet id = CMD_IDS.oneOf()
    nondet r = REQUESTS.oneOf()
    clientSends(c, id, Respond({ session: REQUEST_SESSION.get(r), req: r })),
    nondet id = CMD_IDS.oneOf()
    clientRetries(id),
    nondet s = SESSIONS.oneOf()
    nondet ev = HARNESS_EVENTS.oneOf()
    harnessReports(s, ev),
    commitBatch,
    publishBatch,
    nondet s = SESSIONS.oneOf()
    reactorRuns(s),
    nondet c = CLIENTS.oneOf()
    nondet st = STREAMS.oneOf()
    // Only where defects are on: one more choice moves the other instances' walks (see USAGE_LIMITS).
    if (FEED_DEFECT == "none") any { subscribe(c, st), readCut(c, st), deliver(c, st), streamEnds(c, st) }
    else any {
      subscribe(c, st), readCut(c, st), deliver(c, st), streamEnds(c, st),
      upstreamDefect(c, st), upstreamInterrupted(c, st), feedRestarts(c, st), reconnect(c),
    },
    crash,
    restart,
  }

  /**
   * `step`, with caches overflowing and a feed's own steps once more: overflows in `step` would
   * take most feeds fresh and thin `witnessResumedAfterDrop` (ENG-1479).
   */
  action feedStep = any {
    step,
    nondet c = CLIENTS.oneOf()
    nondet st = STREAMS.oneOf()
    any {
      cacheOverflows(c, st), subscribe(c, st), readCut(c, st), deliver(c, st),
      upstreamInterrupted(c, st), reconnect(c),
    },
  }

  /**
   * `step`, with Stop's own choices once more: each kind of event added to `step` thins the
   * walk, and a Stop needs several in a row (asked, unanswered, forced or continued).
   * The Engine trace exercises HStopUnattended directly, keeping this walk's witnesses.
   */
  action stopStep = any {
    step,
    nondet c = CLIENTS.oneOf()
    nondet id = CMD_IDS.oneOf()
    nondet s = SESSIONS.oneOf()
    any {
      clientSends(c, id, Interrupt(s)),
      { nondet n = Set(1, 2).oneOf(); clientSends(c, id, InterruptTurn({ session: s, turn: n })) },
      clientSends(c, id, ForceStop(s)),
      clientSends(c, id, Continue(s)),
    },
    nondet s = SESSIONS.oneOf()
    nondet ev = Set(HTurnInterrupted, HStopExpired, HStopStuck, HStopForced, HStopForceFailed).oneOf()
    harnessReports(s, ev),
  }

  /** `step`, with Harnesses that crash (ENG-1172): in `stopStep` it would thin `witnessServerLost`. */
  action crashStep = any {
    step,
    nondet s = SESSIONS.oneOf()
    any { harnessReports(s, HTurnEnded), harnessReports(s, HCrashed) },
    nondet s = SESSIONS.oneOf()
    reactorRuns(s),
  }

  // ── Safety properties ─────────────────────────────────────────────────────

  /** The global sequence has no gaps. */
  val gaplessLog: bool = log.indices().forall(i => log[i].seq == i + 1)

  pure def isPrefix(p: List[int], l: List[int]): bool =
    p.length() <= l.length() and p.indices().forall(i => p[i] == l[i])

  /**
   * Every Client's view of every stream is exactly the committed sequence so far:
   * no gaps, no duplicates, no reordering, across drops, reconnects and restarts.
   */
  val feedsAreCommittedPrefixes: bool =
    FEED_KEYS.forall(k => isPrefix(feeds.get(k).seen, streamSeqs(log, k._2)))

  /** Anything a Client heard back is backed by a durable receipt and, if it wrote, by committed events. */
  val answersAreCommitted: bool =
    CMD_IDS.forall(id =>
      answers.get(id).length() == 0 or match receipts.get(id) {
        | NoReceipt => false
        | Refused => answers.get(id).foldl(true, (ok, o) => ok and o == Rejected)
        | Applied(n) =>
          (n == 0 or (n <= log.length() and log[n - 1].cmd == id))
            and answers.get(id).foldl(true, (ok, o) => ok and (o == Ok(n) or o == Dup(n)))
      })

  /** Only the first attempt of a command id is ever decided: at most one `Ok`. */
  val retriesApplyOnce: bool =
    CMD_IDS.forall(id =>
      answers.get(id).foldl(0, (n, o) => match o { | Ok(_) => n + 1 | _ => n }) <= 1
        and log.indices().filter(i =>
          log[i].cmd == id and match log[i].kind {
            | TurnStarted(_) => true
            | ApprovalResolved(_) => true
            | _ => false
          }).size() <= 1)

  /** A command's events are contiguous and all carry its id: one decision, applied once. */
  val commandEventsContiguous: bool =
    CMD_IDS.forall(id => {
      val at = log.indices().filter(i => log[i].cmd == id)
      at.forall(i => at.forall(j => i <= j implies to(i, j).forall(m => log[m].cmd == id)))
    })

  pure def closes(k: EventKind, r: str): bool =
    match k {
      | ApprovalResolved(x) => x.req == r
      | ApprovalWithdrawn(x) => x.req == r
      | _ => false
    }

  /** Each approval request is resolved or withdrawn at most once, and only after it was requested. */
  val approvalsCloseOnce: bool =
    REQUESTS.forall(r => {
      val closed = log.indices().filter(i => closes(log[i].kind, r))
      val opened = log.indices().filter(i => log[i].kind == ApprovalRequested(r))
      closed.size() <= 1 and opened.size() <= 1
        and closed.forall(i => opened.exists(j => j < i))
    })

  /** First answer wins: one Client's answer is accepted, and it is the one recorded. */
  val firstAnswerWins: bool =
    REQUESTS.forall(r => {
      val accepted = CMD_IDS.filter(id =>
        sentBy.get(id) != "" and sentCmd.get(id) == Respond({ session: REQUEST_SESSION.get(r), req: r })
          and answers.get(id).indices().exists(i => match answers.get(id)[i] { | Ok(_) => true | _ => false }))
      accepted.size() <= 1
        and accepted.forall(id => log.indices().exists(i =>
          log[i].kind == ApprovalResolved({ req: r, by: sentBy.get(id) }) and log[i].cmd == id))
    })

  /** After a restart no request from before it is still pending. */
  val restartWithdrawsApprovals: bool =
    SESSIONS.forall(s => viewOf(log, s).pending.forall(r =>
      log.indices().exists(i => i >= lastRestart and log[i].kind == ApprovalRequested(r))))

  /**
   * Only a command continues an interrupted Turn (a Client's, or Resume at reset's Continue,
   * which checks the stamped owner). A live Harness may start a fresh Turn from Idle or with matching admission from Limited.
   */
  val noAutoContinue: bool =
    log.indices().forall(i => match log[i].kind {
      | TurnStarted(start) => {
          val before = viewOf(log.slice(0, i), log[i].session)
          if (start.continued) log[i].cmd != "" and start.owner == before.owner
          else log[i].cmd != "" or (acceptsNativeTurn(before) and (before.state != "limited"
            or before.owner == Standalone or (before.owner != MissingStamp and start.owner == before.owner)))
        }
      | UserTurnStarted => acceptsTurn(viewOf(log.slice(0, i), log[i].session))
      | _ => true
    })
      and harness.forall(s => log.indices().exists(i =>
        i >= lastRestart and log[i].session == s and log[i].cmd != ""
          and match log[i].kind { | TurnStarted(_) => true | _ => false }))

  /**
   * An Interrupted Turn leaves its session Needs You (Limited, when a usage limit stopped it)
   * until a command continues or replaces it, or the session is archived. One the user stopped
   * rests instead: Idle when the Harness ended it, Dormant once its Harness is gone.
   */
  val interruptedNeedsYou: bool =
    SESSIONS.forall(s => {
      val v = viewOf(log, s)
      v.turn == "interrupted"
        implies (v.state == "needs-you" or (v.state == "limited" and not(v.stopAsked)) or v.archivedSinceTurn
          or (v.stopAsked and (v.state == "idle" or v.state == "dormant")))
    })

  /** A Stop is recorded only for a Turn in flight, and once per run of that Turn (ENG-1131). */
  val stopOncePerTurn: bool =
    log.indices().forall(i => log[i].kind == InterruptRequested implies {
      val before = viewOf(log.slice(0, i), log[i].session)
      before.turn == "working" and not(before.stopAsked) and log[i].cmd != ""
    })

  /**
   * Only the Daemon ends a Turn Interrupted straight into Dormant, and only after a recorded Stop.
   */
  val expiryNeedsAStop: bool =
    log.indices().forall(i =>
      (i > 0 and log[i].kind == StateChanged("dormant") and log[i - 1].kind == TurnEnded("interrupted")
        and log[i - 1].session == log[i].session)
        implies (log[i].cmd == "" and viewOf(log.slice(0, i), log[i].session).stopAsked))

  /** Dormant sessions have no Harness that can start a Turn. */
  val dormantHasNoHarness: bool =
    harness.forall(s => viewOf(log, s).state != "dormant")

  /**
   * A Stop that names a Turn is recorded only for that Turn: never for one the Client didn't
   * mean, such as a Turn another Client started while this one was away (ENG-1685).
   */
  val stopNamesItsTurn: bool =
    log.indices().forall(i => (log[i].kind == InterruptRequested and CMD_IDS.contains(log[i].cmd)) implies
      match sentCmd.get(log[i].cmd) {
        | InterruptTurn(x) => inFlight(viewOf(log.slice(0, i), log[i].session), x.turn)
        | _ => true
      })

  /**
   * A Stop that ran out is recorded unconfirmed once, by the Daemon, for a Turn in flight whose
   * Stop was recorded: the grace is not taken twice.
   */
  val unconfirmedOncePerStop: bool =
    log.indices().forall(i => log[i].kind == InterruptUnconfirmed implies {
      val before = viewOf(log.slice(0, i), log[i].session)
      before.turn == "working" and before.stopAsked and not(before.stuck) and log[i].cmd == ""
    })

  /**
   * A Turn that didn't stop is never shown stopped and nothing starts beside it: its session
   * stays Working or Needs You (ENG-1131). Only its end, a forced Stop or a restart frees it.
   */
  val stuckIsNotStopped: bool =
    SESSIONS.forall(s => {
      val v = viewOf(log, s)
      (v.stuck and v.turn == "working") implies (v.state == "working" or v.state == "needs-you")
    })

  /** No Turn starts in a session whose Turn didn't stop. */
  val stuckBlocksTurns: bool =
    log.indices().forall(i =>
      (match log[i].kind { | TurnStarted(_) => true | UserTurnStarted => true | _ => false })
        implies {
          val before = viewOf(log.slice(0, i), log[i].session)
          not(before.stuck and before.turn == "working")
        })

  /** An item belongs to an existing Turn and does not change the session's lifecycle view. */
  val itemsPreserveSession: bool =
    log.indices().forall(i => match log[i].kind {
      | ItemCompleted(turn) => {
        val before = viewOf(log.slice(0, i), log[i].session)
        0 < turn and turn <= before.turns and before == viewOf(log.slice(0, i + 1), log[i].session)
      }
      | _ => true
    })

  /** An approval is pending only while a Turn is in flight to answer it for (finding 3). */
  val approvalsNeedATurn: bool =
    SESSIONS.forall(s => {
      val v = viewOf(log, s)
      v.pending.size() > 0 implies v.turn == "working"
    })

  /** A session is Failed only over a Turn that failed: a crash with none in flight fails nothing (ENG-1172). */
  val failedHasAFailedTurn: bool =
    SESSIONS.forall(s => viewOf(log, s).state == "failed" implies viewOf(log, s).turn == "failed")

  /** A session is Working only with a Turn in flight (finding 3). */
  val workingHasATurn: bool =
    SESSIONS.forall(s => {
      val v = viewOf(log, s)
      v.state == "working" implies v.turn == "working"
    })

  /** An Archived session holds no Turn in flight and no pending approval (finding 2). */
  val archivedIsClosed: bool =
    SESSIONS.forall(s => {
      val v = viewOf(log, s)
      v.state == "archived" implies (v.turn != "working" and v.pending.size() == 0)
    })

  /**
   * A host feed can still make progress: the next host-stream event after the
   * last one it saw does not make it reopen (finding 1). When this fails the
   * feed reopens from `last`, the replay has the same gap, and it never advances.
   */
  /**
   * An accepted Turn is never in flight again, and acceptance never passes the
   * Turns that exist (finding 4: Continue reopened an accepted Interrupted Turn).
   */
  val acceptedNeverInFlight: bool =
    SESSIONS.forall(s => {
      val v = viewOf(log, s)
      v.accepted <= v.turns and not(v.turn == "working" and v.accepted == v.turns and v.accepted > 0)
    })

  /** Each session's `TurnsAccepted` events only move forward. */
  val acceptedOnlyForward: bool =
    log.indices().forall(i => log.indices().forall(j =>
      (i < j and log[i].session == log[j].session) implies match log[i].kind {
        | TurnsAccepted(a) => match log[j].kind { | TurnsAccepted(b) => a < b | _ => true }
        | _ => true
      }))

  /** A Workspace is removed only once every session in it is Archived. */
  val removalNeedsArchived: bool =
    log.indices().forall(i => log[i].kind == WorkspaceRemoved implies
      SESSIONS.forall(s => viewOf(log.slice(0, i), s).state == "archived"))

  /**
   * Removal is final: nothing is recorded for a purged session afterwards (no command,
   * Harness report or recovery reaches it), and the Workspace is removed once.
   */
  val removalIsFinal: bool =
    log.indices().forall(i => log[i].kind == WorkspaceRemoved implies
      log.indices().forall(j => j > i implies
        (not(SESSIONS.contains(log[j].session)) and log[j].kind != WorkspaceRemoved)))

  val hostFeedCanProgress: bool =
    CLIENTS.forall(c => {
      val f = feeds.get((c, HOST))
      val later = streamSeqs(log, HOST).select(x => f.last != NONE and x > f.last)
      later.length() == 0 or not(handle(f, Ev(later[0]), HOST, log).reopen)
    })

  /**
   * A feed never hangs: its stream is open or about to (re)open, or the feed failed and said so.
   * A failed feed stays closed: it never resubscribes on its own.
   */
  val feedsFailVisibly: bool =
    FEED_KEYS.forall(k => subs.get(k).phase != "frozen"
      and (feeds.get(k).failed implies subs.get(k).phase == "closed"))

  /**
   * A feed resumes from a cursor only while it holds a Snapshot: a cursor gets only the suffix
   * after it, so a local subscriber joining with no cached base would start mid-stream (ENG-1479).
   */
  val feedsResumeFromABase: bool =
    FEED_KEYS.forall(k => (subs.get(k).phase != "closed" and subs.get(k).after != NONE)
      implies feeds.get(k).base)

  /** A new local subscriber can replay readiness only after this upstream's catch-up. */
  val readinessIsCurrent: bool =
    FEED_KEYS.forall(k => {
      val sub = subs.get(k)
      feeds.get(k).synchronized == (sub.phase == "open" and sub.pre.length() == 0)
    })

  /** The index of the latest event of `session` before `before` satisfying `p`; NONE if none. */
  pure def lastBefore(events: List[Event], session: str, before: int, p: EventKind => bool): int =
    events.indices().filter(j => j < before and events[j].session == session and p(events[j].kind))
      .fold(NONE, (m, j) => if (j > m) j else m)

  pure def isTurnEnd(k: EventKind): bool = match k { | TurnEnded(_) => true | _ => false }

  /**
   * Seeing a session commits only to clear an Unseen (ADR 0140): every `SeenChanged` follows a
   * Turn that ended after the session was last seen, so a seen session is never seen again.
   */
  val seenOnlyClearsUnseen: bool =
    log.indices().forall(i => log[i].kind != SeenChanged or {
      val s = log[i].session
      lastBefore(log, s, i, isTurnEnd) > lastBefore(log, s, i, k => k == SeenChanged)
    })

  /** A `SeenChanged` comes only from a Client's `MarkSessionSeen`, and is that command's only event. */
  val seenChangesNothingElse: bool =
    log.indices().forall(i => log[i].kind != SeenChanged or (
      log[i].cmd != ""
        and log.indices().forall(j => j == i or log[j].cmd != log[i].cmd)
    ))

  val safety: bool = all {
    gaplessLog,
    feedsAreCommittedPrefixes,
    answersAreCommitted,
    retriesApplyOnce,
    commandEventsContiguous,
    approvalsCloseOnce,
    firstAnswerWins,
    restartWithdrawsApprovals,
    noAutoContinue,
    interruptedNeedsYou,
    stopOncePerTurn,
    expiryNeedsAStop,
    dormantHasNoHarness,
    unconfirmedOncePerStop,
    stopNamesItsTurn,
    stuckIsNotStopped,
    stuckBlocksTurns,
    approvalsNeedATurn,
    failedHasAFailedTurn,
    workingHasATurn,
    itemsPreserveSession,
    archivedIsClosed,
    hostFeedCanProgress,
    feedsFailVisibly,
    feedsResumeFromABase,
    readinessIsCurrent,
    acceptedNeverInFlight,
    acceptedOnlyForward,
    removalNeedsArchived,
    removalIsFinal,
    seenOnlyClearsUnseen,
    seenChangesNothingElse,
  }

  // ── Witnesses: states the checks must actually reach (`quint run --witnesses`) ──

  val witnessDropped: bool = FEED_KEYS.exists(k => subs.get(k).dropped)
  val witnessFeedFailed: bool = FEED_KEYS.exists(k => feeds.get(k).failed)
  /** A feed whose cache overflowed reopened fresh, then took a Snapshot again. */
  val witnessOverflowResumed: bool =
    FEED_KEYS.exists(k => subs.get(k).phase == "open" and subs.get(k).after == NONE
      and feeds.get(k).last != NONE and subs.get(k).pre.length() > 0)
  /** A feed resumed on a later connection epoch, from its cursor. */
  val witnessReconnected: bool =
    FEED_KEYS.exists(k => subs.get(k).phase == "open" and subs.get(k).epoch > 1 and subs.get(k).after != NONE)
  val witnessResumedAfterDrop: bool =
    FEED_KEYS.exists(k => subs.get(k).phase == "open" and subs.get(k).after != NONE
      and subs.get(k).pre.length() > 1)
  val witnessDuplicateAnswered: bool =
    CMD_IDS.exists(id => answers.get(id).indices().exists(i => match answers.get(id)[i] { | Dup(_) => true | _ => false }))
  val witnessRetryAfterCrash: bool =
    crashes > 0 and CMD_IDS.exists(id => answers.get(id).length() > 0 and receipts.get(id) != NoReceipt
      and log.indices().exists(i => log[i].cmd == id and i < lastRestart))
  val witnessAnswerRace: bool =
    REQUESTS.exists(r => log.indices().exists(i => match log[i].kind { | ApprovalResolved(x) => x.req == r | _ => false })
      and CMD_IDS.exists(id => sentCmd.get(id) == Respond({ session: REQUEST_SESSION.get(r), req: r })
        and sentBy.get(id) != "" and answers.get(id).indices().exists(i => answers.get(id)[i] == Rejected)))
  val witnessHarnessWithdrew: bool =
    log.indices().exists(i => match log[i].kind { | ApprovalWithdrawn(x) => x.by == "harness" | _ => false })
  val witnessRestartWithdrew: bool =
    log.indices().exists(i => match log[i].kind { | ApprovalWithdrawn(x) => x.by == "daemon" | _ => false })
  val witnessContinued: bool = log.indices().exists(i => log[i].kind == sessionStart(true))
  /** A usage limit stopped a Turn (Continue from Limited: `aUsageLimitWaitsForContinueTest`). */
  val witnessLimited: bool = log.indices().exists(i => log[i].kind == StateChanged("limited"))
  /** A Limited session's Turn continued (by the user, or at the reset). */
  val witnessLimitContinued: bool =
    log.indices().exists(i => log[i].kind == sessionStart(true)
      and viewOf(log.slice(0, i), log[i].session).state == "limited")
  /** A Turn started right after a Failed one: a Retry. */
  val witnessRetried: bool =
    log.indices().exists(i => i > 0 and log[i].kind == sessionStart(false) and log[i].cmd != ""
      and viewOf(log.slice(0, i), log[i].session).turn == "failed")
  /** A Stop is pending: recorded, with its Turn still in flight. */
  val witnessStopPending: bool =
    SESSIONS.exists(s => viewOf(log, s).turn == "working" and viewOf(log, s).stopAsked)
  /** The Harness ended the Turn it was asked to stop. */
  val witnessStopConfirmed: bool =
    log.indices().exists(i => log[i].kind == StateChanged("idle")
      and viewOf(log.slice(0, i), log[i].session).turn == "interrupted")
  /** After an expiry or a cancelled reconnect, the Daemon ended the Turn and went Dormant. */
  val witnessStopExpired: bool =
    log.indices().exists(i => i > 0 and log[i].kind == StateChanged("dormant")
      and log[i - 1].kind == TurnEnded("interrupted") and log[i - 1].session == log[i].session
      and not(viewOf(log.slice(0, i - 1), log[i].session).stuck))
  /** The grace ran out on a Turn that closing wouldn't stop: still in flight, unconfirmed. */
  val witnessStopStuck: bool =
    SESSIONS.exists(s => viewOf(log, s).turn == "working" and viewOf(log, s).stuck)
  /** A forced Stop ended a Turn that didn't stop, and the session went Dormant. */
  val witnessStopForced: bool =
    log.indices().exists(i => i > 0 and log[i].kind == StateChanged("dormant")
      and log[i - 1].kind == TurnEnded("interrupted") and log[i - 1].session == log[i].session
      and viewOf(log.slice(0, i - 1), log[i].session).stuck)
  /** A Turn in flight was interrupted by its server's restart: its session Needs You. */
  val witnessServerLost: bool =
    log.indices().exists(i => i > 0 and log[i].kind == StateChanged("needs-you") and log[i].cmd == ""
      and i >= lastRestart and viewOf(log.slice(0, i), log[i].session).turn == "interrupted")
  /** A Harness crashed while Idle: the last Turn gained the Notice and the session went Dormant. */
  val witnessIdleCrash: bool =
    log.indices().exists(i => i > 0 and log[i].kind == StateChanged("dormant") and log[i].cmd == ""
      and log[i - 1].session == log[i].session
      and (match log[i - 1].kind { | ItemCompleted(_) => true | _ => false }))
  /** The Harness itself ended a Turn that hadn't stopped in time. */
  val witnessStuckEnded: bool =
    log.indices().exists(i => log[i].kind == StateChanged("idle")
      and viewOf(log.slice(0, i), log[i].session).turn == "interrupted"
      and viewOf(log.slice(0, i), log[i].session).stuck)
  /** A second Stop of the same Turn was accepted and recorded nothing. */
  val witnessStopAgain: bool =
    CMD_IDS.exists(id => match sentCmd.get(id) { | Interrupt(_) => true | _ => false }
      and sentBy.get(id) != "" and receipts.get(id) == Applied(0))
  /** A Stopped Turn continued: the request is cleared with it. */
  val witnessStopContinued: bool =
    log.indices().exists(i => log[i].kind == sessionStart(true)
      and viewOf(log.slice(0, i), log[i].session).stopAsked)
  val witnessBatchOfTwo: bool = toSettle.length() + toPublish.length() > 0 and toSettle.length() >= 2
  val witnessArchived: bool = log.indices().exists(i => log[i].kind == StateChanged("archived"))
  val witnessUnarchived: bool =
    log.indices().exists(i => log[i].kind == StateChanged("dormant") and log[i].cmd != "")
  val witnessArchiveRefused: bool =
    CMD_IDS.exists(id => match sentCmd.get(id) { | Archive(_) => true | _ => false }
      and sentBy.get(id) != "" and answers.get(id).indices().exists(i => answers.get(id)[i] == Rejected))
  /** A request about to be decided for a Turn that is not (or no longer) in flight. */
  val witnessLateRequest: bool =
    queue.indices().exists(i => match queue[i] {
      | HarnessEv(h) => match h.ev {
        | HRequest(_) => not(inFlight(viewOf(log, h.session), h.turn))
        | _ => false
      }
      | _ => false
    })

  val witnessAccepted: bool = log.indices().exists(i => match log[i].kind { | TurnsAccepted(_) => true | _ => false })
  val witnessVerdict: bool = log.indices().exists(i => log[i].kind == ReviewRecorded)
  val witnessAcceptRefused: bool =
    CMD_IDS.exists(id => match sentCmd.get(id) { | AcceptTurns(_) => true | _ => false }
      and sentBy.get(id) != "" and answers.get(id).indices().exists(i => answers.get(id)[i] == Rejected))

  val witnessRemoved: bool = log.indices().exists(i => log[i].kind == WorkspaceRemoved)
  val witnessRemoveRefused: bool =
    CMD_IDS.exists(id => sentCmd.get(id) == RemoveWorkspace
      and sentBy.get(id) != "" and answers.get(id).indices().exists(i => answers.get(id)[i] == Rejected))
  /** A command for a session sent after its Workspace was removed, refused. */
  val witnessPurgedRefused: bool =
    log.indices().exists(i => log[i].kind == WorkspaceRemoved
      and CMD_IDS.exists(id => sentBy.get(id) != "" and sentCmd.get(id) != RemoveWorkspace
        and receipts.get(id) == Refused and not(log.slice(0, i).indices().exists(j => log[j].cmd == id))
        and answers.get(id).indices().exists(k => answers.get(id)[k] == Rejected)))

  val witnessSeen: bool = log.indices().exists(i => log[i].kind == SeenChanged)
  /** Unseen is not a Session State: a session Idle and Unseen at once. */
  val witnessUnseenIdle: bool =
    SESSIONS.exists(s => viewOf(log, s).unseen and viewOf(log, s).state == "idle")
  /** Unseen again: a Turn ended after the session was seen. */
  val witnessUnseenAgain: bool =
    SESSIONS.exists(s => viewOf(log, s).unseen
      and log.indices().exists(i => log[i].session == s and log[i].kind == SeenChanged))
  /** Seeing a seen session: accepted, nothing committed. */
  val witnessSeenNoop: bool =
    CMD_IDS.exists(id => match sentCmd.get(id) { | MarkSeen(_) => true | _ => false }
      and receipts.get(id) == Applied(0))

  // ── Liveness ──────────────────────────────────────────────────────────────

  val vars = (
    log, receipts, up, queue, toPublish, toSettle, toReact, reactor, harness, subs,
    conns, feeds, sentBy, sentCmd, answers, lastRestart, crashes,
  )

  /** Every feed has seen its stream up to the last committed event, or failed visibly. */
  val caughtUp: bool =
    FEED_KEYS.forall(k => feeds.get(k).failed or feeds.get(k).seen == streamSeqs(log, k._2))

  /**
   * Fairness: the Daemon keeps running once it is down (restart), commits and
   * publishes what is queued, and every Client keeps its streams open and reads
   * them. Clients, Harnesses and crashes may do anything else, finitely often
   * (bounded by MAX_LOG / MAX_CRASHES).
   */
  temporal fairness: bool =
    weakFair(restart, vars)
      and weakFair(commitBatch, vars)
      and weakFair(publishBatch, vars)
      and FEED_KEYS.forall(k => weakFair(subscribe(k._1, k._2), vars))
      and FEED_KEYS.forall(k => weakFair(readCut(k._1, k._2), vars))
      and FEED_KEYS.forall(k => weakFair(deliver(k._1, k._2), vars))
      and FEED_KEYS.forall(k => weakFair(streamEnds(k._1, k._2), vars))

  /** A Client that resumes (after a drop, a reconnect or a restart) eventually catches up. */
  temporal feedsCatchUp: bool = fairness implies eventually(always(caughtUp))
}

/** The code as it is: two devices, two sessions, two requests in one session. */
module current {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "fails",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/** Finding 1: the host feed with the gap check (`gapless: true`). Violates `hostFeedCanProgress`. */
module finding1 {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = true,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

// Small instances of the core model, each with a single fault.
module subscriber_skips_mutant {
  import polaris(
    CORE_MUTANT = "subscriberSkips",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 1,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/** MarkSeen on an already-seen session is an accepted no-op: only its receipt can deduplicate it. */
module no_batch_receipts_mutant {
  import polaris(
    CORE_MUTANT = "noBatchReceipts",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "on",
    CLIENTS = Set("mac"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 1,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

module no_restart_withdrawal_mutant {
  import polaris(
    CORE_MUTANT = "noRestartWithdrawal",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 1,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

module answer_without_pending_mutant {
  import polaris(
    CORE_MUTANT = "answerWithoutPending",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 1,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

module no_feed_dedupe_mutant {
  import polaris(
    CORE_MUTANT = "noFeedDedupe",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 1,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/** Finding 2: Archive accepted with a Turn in flight. Violates `archivedIsClosed`. */
module finding2 {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = true,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/** Finding 3: late approval requests recorded. Violates `approvalsNeedATurn` (then `workingHasATurn`). */
module finding3 {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = true,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/**
 * The ENG-1479 mutant: the fresh-Snapshot request after an overflow lasts one open, so an
 * interruption before the Snapshot resumes from a cursor with no base. Violates `feedsResumeFromABase`.
 */
module feed_fresh_once_mutant {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "freshOnce",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/** Finding 5 (ENG-492): an upstream defect leaves the feed open and silent. Violates `feedsFailVisibly`. */
module finding5 {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "freezes",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1", "r2"),
    REQUEST_SESSION = Map("r1" -> "s1", "r2" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/** ENG-1266 mutant: a late item reopens its ended Turn. Violates `itemsPreserveSession`. */
module late_item_reopens_turn_mutant {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = true,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = true,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/**
 * Finding 4: Continue of an accepted Interrupted Turn. Violates
 * `acceptedNeverInFlight`. One session, so the simulator reaches it.
 */
module finding4 {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = true,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 10,
    MAX_CRASHES = 2,
  ).*
}

/**
 * The code as it is, with Clients also accepting Turns and recording Verdicts,
 * in one session so accepting is reached often.
 */
module review {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = true,
    USAGE_LIMITS = false,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2", "k3", "k4", "k5", "k6"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 14,
    MAX_CRASHES = 2,
  ).*
}

/** A smaller instance for Apalache (`quint verify`), which unrolls every step symbolically. */
module small {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1"],
    CMD_IDS = Set("k1", "k2"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 1,
    MAX_LOG = 8,
    MAX_CRASHES = 1,
  ).*
}

/**
 * The code as it is, with Clients also removing the Workspace (ADR 0086): two sessions in
 * one Workspace, so removal needs both Archived first.
 */
module removal {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = true,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4", "k5", "k6"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 12,
    MAX_CRASHES = 1,
  ).*
}

/** The code as it is, with Clients also stopping Turns (ENG-1131). */
module stop {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = true,
    FEED_DEFECT = "none",
    UNSEEN = "off",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4", "k5", "k6"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 12,
    MAX_CRASHES = 1,
  ).*
}

/** The code as it is, with Clients also marking sessions seen (ADR 0140, ENG-1356). */
module unseen {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "on",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4", "k5", "k6"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 12,
    MAX_CRASHES = 1,
  ).*
}

/** A mutant: seeing a seen session commits again. Violates `seenOnlyClearsUnseen`. */
module unseen_recommits_mutant {
  import polaris(
    CORE_MUTANT = "none",
    HOST_FEED_GAPLESS = false,
    ARCHIVE_IGNORES_TURN = false,
    RECORDS_LATE_REQUESTS = false,
    CONTINUES_ACCEPTED = false,
    LATE_ITEM_REOPENS_TURN = false,
    REVIEW_COMMANDS = false,
    USAGE_LIMITS = true,
    WORKSPACE_REMOVAL = false,
    INTERRUPTS = false,
    FEED_DEFECT = "none",
    UNSEEN = "recommits",
    CLIENTS = Set("mac", "phone"),
    SESSION_LIST = ["s1", "s2"],
    CMD_IDS = Set("k1", "k2", "k3", "k4", "k5", "k6"),
    REQUESTS = Set("r1"),
    REQUEST_SESSION = Map("r1" -> "s1"),
    CAPACITY = 2,
    MAX_LOG = 12,
    MAX_CRASHES = 1,
  ).*
}

/** Data approvals refine HRequest/Respond with locality, shared waiters and one-request grants. */
module data_approvals {
  import data_approvals_model(BUG_DEFAULT_GRANT=false,BUG_REUSE_ONCE=false,BUG_SESSION_CARDS=false,BUG_TEAMMATE_HOST=false,BUG_REVOKE_UNLOGGED=false,BUG_EARLIER_REVOKES_LOST=false).* from "./data-approvals"
  run localDefaultTest = init.then(locality("s1/d1/u1",true)).then(changeWrites("s1/d1/u1"))
    .then(read(1,"s1/d1/u1")).then(locality("s1/d1/u1",false))
    .expect(not(admitted(1,"s1/d1/u1")) and safety)
  run duplicateWaitTest = init.then(request(1,"s1/d1/u1")).then(request(2,"s1/d1/u1"))
    .then(waitExpired).expect(data.pending.size() == 2 and data.cards.size() == 1 and safety)
    .then(allow("s1/d1/u1",false,false)).then(read(1,"s1/d1/u1")).then(read(2,"s1/d1/u1"))
    .expect(data.pending.size() == 0 and not(admitted(1,"s1/d1/u1")) and not(admitted(2,"s1/d1/u1")) and safety)
  run serverScopeTest = init.then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",true,true))
    .expect(admitted(2,"s1/d2/u1") and not(admitted(2,"s1/d1/u2")) and safety)
    .then(revoke("s1/d2/u1")).expect(not(admitted(1,"s1/d1/u1")) and safety)
  run turnEndTest = init.then(request(1,"s1/d1/u1")).then(request(2,"s1/d1/u1"))
    .then(endTurn(1)).expect(data.pending.size() == 0 and data.cards.size() == 0 and safety)
    .then(continueTurn(1)).then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",false,false))
    .then(endTurn(1)).then(continueTurn(1)).expect(not(admitted(1,"s1/d1/u1")) and safety)
  run teammateAnswerTest = init.then(request(1,"s1/d1/u1")).then(request(2,"s1/d1/u1"))
    .then(teammateAllow("s1/d1/u1")).expect(admitted(1,"s1/d1/u1") and not(admitted(2,"s1/d1/u1")) and safety)
    .then(request(2,"s1/d1/u1")).then(teammateDeny("s1/d1/u1"))
    .expect(data.denied.size() == 0 and safety).then(request(2,"s1/d1/u1")).expect(data.cards.size() == 1 and safety)
  run revokeSurvivesRebuildTest = init.then(upgrade).then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",false,true))
    .then(revoke("s1/d1/u1")).then(rebuild).expect(not(admitted(1,"s1/d1/u1")) and safety)
  run earlierRevokeSurvivesRebuildTest = init.then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",true,true))
    .then(revoke("s1/d1/u1")).then(upgrade).then(rebuild).expect(not(admitted(1,"s1/d1/u1")) and safety)
}
module data_approvals_teammate_mutant {
  import data_approvals_model(BUG_DEFAULT_GRANT=false,BUG_REUSE_ONCE=false,BUG_SESSION_CARDS=false,BUG_TEAMMATE_HOST=true,BUG_REVOKE_UNLOGGED=false,BUG_EARLIER_REVOKES_LOST=false).* from "./data-approvals"
  run exposesTeammateHostTest = init.then(request(1,"s1/d1/u1")).then(request(2,"s1/d1/u1"))
    .then(teammateAllow("s1/d1/u1")).expect(not(safety))
}
module data_approvals_revoke_mutant {
  import data_approvals_model(BUG_DEFAULT_GRANT=false,BUG_REUSE_ONCE=false,BUG_SESSION_CARDS=false,BUG_TEAMMATE_HOST=false,BUG_REVOKE_UNLOGGED=true,BUG_EARLIER_REVOKES_LOST=false).* from "./data-approvals"
  run exposesUnloggedRevokeTest = init.then(upgrade).then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",false,true))
    .then(revoke("s1/d1/u1")).then(rebuild).expect(not(safety))
}
module data_approvals_earlier_mutant {
  import data_approvals_model(BUG_DEFAULT_GRANT=false,BUG_REUSE_ONCE=false,BUG_SESSION_CARDS=false,BUG_TEAMMATE_HOST=false,BUG_REVOKE_UNLOGGED=false,BUG_EARLIER_REVOKES_LOST=true).* from "./data-approvals"
  run exposesEarlierRevokeTest = init.then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",false,true))
    .then(revoke("s1/d1/u1")).then(upgrade).then(rebuild).expect(not(safety))
}
module data_approvals_default_mutant {
  import data_approvals_model(BUG_DEFAULT_GRANT=true,BUG_REUSE_ONCE=false,BUG_SESSION_CARDS=false,BUG_TEAMMATE_HOST=false,BUG_REVOKE_UNLOGGED=false,BUG_EARLIER_REVOKES_LOST=false).* from "./data-approvals"
  run exposesDefaultGrantTest = init.then(locality("s1/d1/u1",true)).then(changeWrites("s1/d1/u1"))
    .then(locality("s1/d1/u1",false)).then(read(1,"s1/d1/u1")).expect(not(safety))
}
module data_approvals_once_mutant {
  import data_approvals_model(BUG_DEFAULT_GRANT=false,BUG_REUSE_ONCE=true,BUG_SESSION_CARDS=false,BUG_TEAMMATE_HOST=false,BUG_REVOKE_UNLOGGED=false,BUG_EARLIER_REVOKES_LOST=false).* from "./data-approvals"
  run exposesReusableGrantTest = init.then(request(1,"s1/d1/u1")).then(allow("s1/d1/u1",false,false))
    .then(read(1,"s1/d1/u1")).then(read(1,"s1/d1/u1")).expect(not(safety))
}
module data_approvals_cards_mutant {
  import data_approvals_model(BUG_DEFAULT_GRANT=false,BUG_REUSE_ONCE=false,BUG_SESSION_CARDS=true,BUG_TEAMMATE_HOST=false,BUG_REVOKE_UNLOGGED=false,BUG_EARLIER_REVOKES_LOST=false).* from "./data-approvals"
  run exposesDuplicateCardsTest = init.then(request(1,"s1/d1/u1")).then(request(2,"s1/d1/u1")).expect(not(safety))
}

/** Computer use (ENG-846): app and headed-input approvals, always-allow and one session per app. */
module computer_use {
  import computer_use_model(BUG_HEADED_ALWAYS=false,BUG_LOCK_SURVIVES_TURN=false,BUG_REMOVED_STILL_ALLOWED=false).* from "./computer-use"
  run perSessionTest = init.then(use(1,"figma",false))
    .expect(cu.cards == Set((1,"figma","app")) and cu.acts == 0 and safety)
    .then(answer(1,"figma","app","session")).then(use(1,"figma",false))
    .expect(cu.controller.get("figma") == 1 and cu.acts == 1 and safety)
    .then(endTurn(1)).then(use(2,"figma",false))
    .expect(cu.cards == Set((2,"figma","app")) and cu.acts == 1 and safety)
  run inUseTest = init.then(use(1,"figma",false)).then(answer(1,"figma","app","always"))
    .then(use(1,"figma",false)).then(use(2,"figma",false))
    .expect(decision(2,"figma",false) == "in-use" and cu.controller.get("figma") == 1 and cu.acts == 1 and safety)
    .then(endTurn(1)).then(use(2,"figma",false))
    .expect(cu.controller.get("figma") == 2 and cu.acts == 2 and cu.cards.size() == 0 and safety)
  run removeAlwaysTest = init.then(use(1,"figma",false)).then(answer(1,"figma","app","always"))
    .then(use(1,"figma",false)).then(removeAlways("figma")).then(use(1,"figma",false))
    .expect(cu.cards == Set((1,"figma","app")) and cu.acts == 1 and safety)
  run headedPerSessionTest = init.then(use(1,"figma",true)).then(answer(1,"figma","app","always"))
    .then(use(1,"figma",true)).expect(cu.cards == Set((1,"figma","headed-input")) and cu.acts == 0 and safety)
    .then(answer(1,"figma","headed-input","always"))
    .expect(cu.cards == Set((1,"figma","headed-input")) and cu.headed.size() == 0 and safety)
    .then(answer(1,"figma","headed-input","session")).then(use(1,"figma",true))
    .expect(witnessHeadedActed and safety).then(endTurn(1))
    .then(use(2,"figma",true))
    .expect(cu.cards == Set((2,"figma","headed-input")) and cu.acts == 1 and safety)
  run deniedAsksAgainTest = init.then(use(1,"notes",false)).then(answer(1,"notes","app","deny"))
    .expect(cu.cards.size() == 0 and decision(1,"notes",false) == "app" and safety)
  run refusedTest = init.then(use(1,"keychain",true))
    .expect(cu.cards.size() == 0 and cu.acts == 0 and decision(1,"keychain",true) == "refused" and safety)
  run turnEndWithdrawsTest = init.then(use(1,"figma",false)).then(endTurn(1))
    .expect(cu.cards.size() == 0 and safety)
  run restartKeepsApprovalsTest = init.then(use(1,"figma",false)).then(answer(1,"figma","app","session"))
    .then(use(1,"figma",false)).then(use(2,"notes",false)).then(restart)
    .expect(cu.controller.get("figma") == NOBODY and cu.cards.size() == 0 and safety)
    .then(startTurn(1)).then(use(1,"figma",false)).expect(cu.acts == 2 and safety)
  run archiveForgetsTest = init.then(use(1,"figma",false)).then(answer(1,"figma","app","session"))
    .then(endTurn(1)).then(archive(1)).then(startTurn(1)).then(use(1,"figma",false))
    .expect(cu.cards == Set((1,"figma","app")) and cu.acts == 0 and safety)
}
module computer_use_headed_mutant {
  import computer_use_model(BUG_HEADED_ALWAYS=true,BUG_LOCK_SURVIVES_TURN=false,BUG_REMOVED_STILL_ALLOWED=false).* from "./computer-use"
  run exposesHeadedAlwaysTest = init.then(use(1,"figma",true)).then(answer(1,"figma","app","always"))
    .then(use(1,"figma",true)).then(answer(1,"figma","headed-input","always")).then(endTurn(1))
    .then(use(2,"figma",true)).expect(not(safety))
}
module computer_use_lock_mutant {
  import computer_use_model(BUG_HEADED_ALWAYS=false,BUG_LOCK_SURVIVES_TURN=true,BUG_REMOVED_STILL_ALLOWED=false).* from "./computer-use"
  run exposesSurvivingLockTest = init.then(use(1,"figma",false)).then(answer(1,"figma","app","session"))
    .then(use(1,"figma",false)).then(endTurn(1)).expect(not(safety))
}
module computer_use_removed_mutant {
  import computer_use_model(BUG_HEADED_ALWAYS=false,BUG_LOCK_SURVIVES_TURN=false,BUG_REMOVED_STILL_ALLOWED=true).* from "./computer-use"
  run exposesRemovedStillAllowedTest = init.then(use(1,"figma",false)).then(answer(1,"figma","app","always"))
    .then(removeAlways("figma")).then(use(1,"figma",false)).expect(not(safety))
}

/** A session asks for computer use while it's off (ENG-846): `request_computer_use`. */
module computer_use_request {
  import computer_use_request_model(BUG_NO_REOPEN=false,BUG_ALLOW_CLEARS=false).* from "./computer-use-request"
  run onClearsAndReopensTest = init.then(ask(1))
    .expect(cr.asks == Set(1) and safety)
    .then(answer(1,"allow")).expect(cr.asks == Set(1) and cr.promised.size() == 0 and safety)
    .then(turnOn).expect(cr.asks.size() == 0 and cr.promised == Set(1) and safety)
    .then(endTurn(1)).expect(cr.tools.get(1) == "none" and safety)
    .then(startTurn(1)).expect(cr.tools.get(1) == "full" and cr.reopened == 1 and safety)
  run notNowKeepsHarnessTest = init.then(ask(1)).then(answer(1,"not-now")).then(endTurn(1))
    .expect(cr.asks.size() == 0 and cr.tools.get(1) == "request" and cr.promised.size() == 0 and safety)
  run turnEndWithdrawsTest = init.then(ask(2)).then(endTurn(2))
    .expect(cr.asks.size() == 0 and safety)
  run alreadyOnTest = init.then(turnOn).then(ask(1))
    .expect(cr.asks.size() == 0 and cr.promised == Set(1) and safety)
}
module computer_use_request_reopen_mutant {
  import computer_use_request_model(BUG_NO_REOPEN=true,BUG_ALLOW_CLEARS=false).* from "./computer-use-request"
  run exposesStaleToolsTest = init.then(ask(1)).then(turnOn).then(endTurn(1)).then(startTurn(1))
    .expect(not(safety))
}
module computer_use_request_allow_mutant {
  import computer_use_request_model(BUG_NO_REOPEN=false,BUG_ALLOW_CLEARS=true).* from "./computer-use-request"
  run exposesAllowClearsTest = init.then(ask(1)).then(answer(1,"allow")).expect(not(safety))
}

/** Schema Diff is a sidecar projection: target attribution never changes Session receipts. */
module data_snapshots {
  type SnapshotState = { turn: int, working: bool, revision: int, baselineRevision: int,
    origin: int, lastEnd: int, baseline: str, captures: int, concurrent: bool, uncertain: bool }
  var snap: SnapshotState
  action init = snap' = { turn: 0, working: false, revision: 0, baselineRevision: -1,
    origin: -1, lastEnd: -1, baseline: "first-use", captures: 0, concurrent: false, uncertain: false }
  action begin = all {
    not(snap.working), snap.turn < 8,
    val stale = snap.origin < 0 or snap.baselineRevision != snap.revision
    snap' = { ...snap, turn: snap.turn + 1, working: true,
      origin: if (stale) snap.turn + 1 else snap.origin,
      baselineRevision: if (stale) snap.revision else snap.baselineRevision,
      captures: snap.captures + (if (stale) 1 else 0),
      baseline: if (stale) (if (snap.turn == 0) "turn-start" else "first-use") else if (snap.lastEnd == snap.turn) "previous-turn-end" else "first-use",
      concurrent: false, uncertain: false }
  }
  action activity(sameTarget: bool, otherSession: bool): bool = snap' = { ...snap,
    revision: snap.revision + (if (sameTarget) 1 else 0),
    concurrent: snap.concurrent or (sameTarget and otherSession and snap.working),
    uncertain: snap.uncertain or (sameTarget and snap.working) }
  action finish(used: bool): bool = all {
    snap.working,
    snap' = { ...snap, working: false,
      origin: if (used) snap.turn else snap.origin,
      lastEnd: if (used) snap.turn else snap.lastEnd,
      baselineRevision: if (used) snap.revision else snap.baselineRevision,
      captures: snap.captures + (if (used) 1 else 0) }
  }
  action step = any { begin, finish(true), finish(false), activity(true,true), activity(true,false), activity(false,true) }
  val safety = all { snap.captures >= 0, snap.origin <= snap.turn,
    snap.concurrent implies snap.uncertain,
    (snap.baseline == "previous-turn-end" and snap.working) implies snap.lastEnd == snap.turn - 1 }
  run carriedProvenanceTest = init.then(begin).then(finish(false)).then(begin)
    .expect(snap.captures == 1 and snap.origin == 1 and snap.baseline == "first-use" and safety)
  run adjacentEndTest = init.then(begin).then(finish(true)).then(begin)
    .expect(snap.captures == 2 and snap.origin == 1 and snap.baseline == "previous-turn-end" and safety)
  run userActivityStalesTest = init.then(begin).then(finish(true)).then(activity(true,false)).then(begin)
    .expect(snap.captures == 3 and snap.origin == 2 and snap.baseline == "first-use" and safety)
  run unrelatedTargetTest = init.then(begin).then(finish(true)).then(activity(false,true)).then(begin)
    .expect(snap.captures == 2 and snap.baseline == "previous-turn-end" and safety)
  run concurrentWriterTest = init.then(begin).then(activity(true,true)).then(finish(true))
    .expect(snap.concurrent and snap.uncertain and safety)
}

/** ENG-659: per-request inspector authority refines Session approvals, never a remembered grant. */
module profile_attach {
  var a: { working: bool, writable: bool, registered: bool, pending: bool,
    credit: int, approved: int, opened: int, capturing: bool, listening: bool, user: bool, grant: bool }
  action init = a' = { working: true, writable: true, registered: true, pending: false,
    credit: 0, approved: 0, opened: 0, capturing: false, listening: false, user: false, grant: true }
  action request = all { a.working, a.writable, a.registered, not(a.pending), a.credit == 0,
    a' = { ...a, pending: true } }
  action allow(remember: bool): bool = all { a.pending,
    a' = if (remember) a else { ...a, pending: false, credit: 1, approved: a.approved + 1 } }
  action deny = all { a.pending, a' = { ...a, pending: false, credit: 0 } }
  action attach = all { a.working, a.writable, a.registered, a.credit == 1, not(a.capturing),
    a' = { ...a, credit: 0, opened: a.opened + 1, capturing: true, user: false } }
  action userCapture = all { a.writable, a.registered, not(a.capturing),
    a' = if (a.grant) { ...a, capturing: true, user: true } else a }
  action revokeGrant = a' = { ...a, grant: false }
  action close = a' = { ...a, capturing: false }
  action endTurn = a' = { ...a, working: false, pending: false, credit: 0, capturing: a.capturing and a.user }
  action readonly = a' = { ...a, writable: false, credit: 0, capturing: false }
  action disconnect = a' = { ...a, registered: false, credit: 0, capturing: false }
  action step = any { request, allow(false), allow(true), deny, attach, userCapture, revokeGrant, close, endTurn, readonly, disconnect }
  val safety = all {
    a.opened <= a.approved,
    a.credit >= 0 and a.credit <= 1,
    not(a.listening),
    a.capturing implies ((a.working or a.user) and a.writable and a.registered),
    not(a.working) implies not(a.pending)
  }
  run approvedCaptureTest = init.then(request).then(allow(false)).then(attach).then(close)
    .expect(a.opened == 1 and a.credit == 0 and not(a.capturing) and safety)
  run rememberedRefusedTest = init.then(request).then(allow(true))
    .expect(a.pending and a.credit == 0 and a.approved == 0 and safety)
  run deniedTest = init.then(request).then(deny)
    .expect(a.opened == 0 and a.credit == 0 and not(a.pending) and safety)
  run everyAttachNeedsApprovalTest = init.then(request).then(allow(false)).then(attach).then(close)
    .then(request).then(allow(false)).then(attach)
    .expect(a.opened == 2 and a.approved == 2 and safety)
  run turnEndRevokesTest = init.then(request).then(allow(false)).then(endTurn)
    .expect(a.credit == 0 and a.opened == 0 and safety)
  run lostDaemonClosesTest = init.then(request).then(allow(false)).then(attach).then(disconnect)
    .expect(not(a.capturing) and safety)
  run idleUserCaptureTest = init.then(endTurn).then(userCapture)
    .expect(a.capturing and not(a.pending) and a.approved == 0 and safety)
  run userGrantRequiredTest = init.then(endTurn).then(revokeGrant).then(userCapture)
    .expect(not(a.capturing) and safety)
  run userCaptureSurvivesTurnEndTest = init.then(userCapture).then(endTurn)
    .expect(a.capturing and safety)
}

/** Session Grants, user-owned Approvals and Starter-chain spending (ADR 0119, ENG-1022). */
module session_grants {
  pure val IDS = 0.to(8)
  pure val KINDS = Set("start", "turn", "settings")
  type State = {
    ancestors: int -> Set[int], present: Set[int], running: Set[int], workers: Set[int],
    grants: int -> Set[str], workspace: Set[str], limits: int -> int, hostLimit: int,
    pending: bool, caller: int, target: int, kind: str, rememberable: bool,
    credit: bool, refused: bool, approvals: int, uses: int,
    remoteStarted: Set[int], remoteTurns: Set[int],
    subagentParent: int -> int, archived: Set[int], modes: int -> int
  }
  var s: State
  pure def capMode(mode: int, ceiling: int): int = if (mode > ceiling) ceiling else mode
  def underParent(a: int, mode: int): bool = {
    val parent = s.subagentParent.get(a)
    parent < 0 or mode <= s.modes.get(parent)
  }
  def chain(a: int, b: int): bool = a == b or s.ancestors.get(a).contains(b) or s.ancestors.get(b).contains(a)
  def used(a: int): int = s.running.exclude(s.workers).filter(b => s.subagentParent.get(b) < 0 and s.ancestors.get(b).contains(a)).size()
  def limitOf(a: int): int = if (s.limits.get(a) < 0) s.hostLimit else s.limits.get(a)
  def mayWake(a: int): bool = s.running.contains(a) or s.subagentParent.get(a) >= 0 or s.ancestors.get(a).forall(parent => used(parent) < limitOf(parent))
  def grantable(a: int, kind: str): bool =
    KINDS.contains(kind) and (kind != "start" or s.subagentParent.get(a) < 0)
  def allowed(a: int, kind: str, target: int): bool =
    grantable(a,kind) and (s.grants.get(a).contains(kind) or s.workspace.contains(kind)) and (kind != "turn" or chain(a,target))
  action init = s' = {
    ancestors: IDS.mapBy(_ => Set()), present: Set(0), running: Set(0), workers: Set(),
    grants: IDS.mapBy(_ => Set("read", "comment")), workspace: Set("read", "comment"), limits: IDS.mapBy(_ => -1), hostLimit: 5,
    pending: false, caller: 0, target: 0, kind: "start", rememberable: true,
    credit: false, refused: false, approvals: 0, uses: 0,
    remoteStarted: Set(), remoteTurns: Set(),
    subagentParent: IDS.mapBy(_ => -1), archived: Set(), modes: IDS.mapBy(_ => 0)
  }
  action request(a: int, kind: str, target: int): bool = all {
    s.present.contains(a), not(s.pending),
    allowed(a,kind,target) or s.running.contains(a),
    val ask = grantable(a,kind) and not(allowed(a,kind,target))
    s' = { ...s, caller: a, target: target, kind: kind,
      rememberable: kind != "turn" or chain(a,target),
      running: if (ask) s.running.exclude(Set(a)) else s.running,
      pending: ask,
      credit: allowed(a,kind,target), refused: not(grantable(a,kind)) }
  }
  action allow(user: bool, scope: str): bool = all {
    s.pending,
    s' = if (not(user) or not(mayWake(s.caller)) or (scope != "once" and not(s.rememberable))) s else {
      ...s, pending: false, credit: true, running: s.running.union(Set(s.caller)), approvals: s.approvals + 1,
      grants: if (scope == "session") s.grants.set(s.caller, s.grants.get(s.caller).union(Set(s.kind))) else s.grants,
      workspace: if (scope == "workspace") s.workspace.union(Set(s.kind)) else s.workspace }
  }
  action deny = all { s.pending, mayWake(s.caller), s' = { ...s, pending: false, credit: false, running: s.running.union(Set(s.caller)) } }
  action start(child: int): bool = all {
    s.credit, s.kind == "start", not(s.present.contains(child)),
    val parents = s.ancestors.get(s.caller).union(Set(s.caller))
    val fits = parents.forall(a => used(a) < limitOf(a))
    s' = if (not(fits) or s.subagentParent.get(s.caller) >= 0) { ...s, credit: false, refused: true } else {
      ...s, present: s.present.union(Set(child)), running: s.running.union(Set(child)),
      ancestors: s.ancestors.set(child, parents), credit: false, refused: false, uses: s.uses + 1 }
  }
  action act = all { s.credit, s.kind != "start", s' = { ...s, credit: false, uses: s.uses + 1 } }
  action stop(child: int): bool = s' = { ...s, running: s.running.exclude(Set(child)) }
  action worker(child: int): bool = all {
    not(s.present.contains(child)),
    s' = { ...s, present: s.present.union(Set(child)), running: s.running.union(Set(child)), workers: s.workers.union(Set(child)) }
  }
  action subagentStart(parent: int, child: int, mode: int): bool = all {
    s.present.contains(parent), not(s.present.contains(child)),
    val ok = s.running.contains(parent) and not(s.archived.contains(parent)) and
      s.subagentParent.get(parent) < 0 and mode <= s.modes.get(parent)
    s' = if (not(ok)) { ...s, refused: true } else { ...s, refused: false,
      present: s.present.union(Set(child)), running: s.running.union(Set(child)), modes: s.modes.set(child, mode),
      subagentParent: s.subagentParent.set(child, parent),
      ancestors: s.ancestors.set(child, s.ancestors.get(parent).union(Set(parent))) }
  }
  action setPermissionMode(a: int, mode: int): bool = all {
    s.present.contains(a), not(s.archived.contains(a)),
    s' = if (not(underParent(a, mode))) { ...s, refused: true } else {
      ...s, refused: false,
      modes: IDS.mapBy(child =>
        if (child == a) mode
        else if (s.subagentParent.get(child) == a and not(s.archived.contains(child)) and mode < s.modes.get(a))
          capMode(s.modes.get(child), mode)
        else s.modes.get(child)) }
  }
  action unarchiveCapped(a: int): bool = all {
    s.archived.contains(a),
    val parent = s.subagentParent.get(a)
    val mode = if (parent < 0) s.modes.get(a) else capMode(s.modes.get(a), s.modes.get(parent))
    s' = { ...s, archived: s.archived.exclude(Set(a)), modes: s.modes.set(a, mode) }
  }
  action subagentSend(child: int): bool = all {
    s.subagentParent.get(child) >= 0,
    val ok = not(s.archived.contains(child)) and not(s.archived.contains(s.subagentParent.get(child))) and
      underParent(child, s.modes.get(child))
    s' = { ...s, refused: not(ok), running: if (ok) s.running.union(Set(child)) else s.running }
  }
  // A child's Stop must finish before Archive commits. child-stop.qnt models the native confirmation.
  action archiveParent(parent: int): bool = all {
    s.present.contains(parent), not(s.running.contains(parent)),
    val busy = s.running.exists(child => s.subagentParent.get(child) == parent)
    s' = if (busy) { ...s, refused: true }
      else { ...s, archived: s.archived.union(Set(parent)), refused: false }
  }
  action raiseLimit(a: int): bool = s' = { ...s, limits: s.limits.set(a, limitOf(a) + 1) }
  action raiseHostLimit = s' = { ...s, hostLimit: s.hostLimit + 1 }
  /** A Remote Agent (ADR 0124) starts a root session: no Starter chain, so no budget. */
  action remoteStart(child: int): bool = all {
    not(s.present.contains(child)),
    s' = { ...s, present: s.present.union(Set(child)), running: s.running.union(Set(child)),
      remoteStarted: s.remoteStarted.union(Set(child)), refused: false }
  }
  /** Only a Turn to a session it started; anything else is refused, never held for an Approval (ENG-1192). */
  action remoteAct(kind: str, target: int): bool = all {
    s.present.contains(target),
    val ok = kind == "turn" and s.remoteStarted.contains(target)
    s' = { ...s, refused: not(ok), uses: if (ok) s.uses + 1 else s.uses,
      remoteTurns: if (ok) s.remoteTurns.union(Set(target)) else s.remoteTurns }
  }
  action endTurn = s' = { ...s, pending: false, credit: false, running: s.running.exclude(Set(s.caller)) }
  action restart = s' = { ...s, pending: false, credit: false, running: Set() }
  action step = {
    nondet a = s.present.oneOf()
    nondet b = IDS.oneOf()
    nondet kind = Set("start", "turn", "settings", "approve", "secret").oneOf()
    nondet mode = 0.to(4).oneOf()
    any { request(a,kind,b), allow(true,"once"), allow(true,"session"), allow(true,"workspace"), allow(false,"session"),
      deny, start(b), act, stop(a), worker(b), raiseLimit(a), raiseHostLimit, endTurn, restart,
      remoteStart(b), remoteAct(kind,a), subagentStart(a,b,mode), archiveParent(a), unarchiveCapped(a),
      setPermissionMode(a,mode), subagentSend(a) }
  }
  val budget = s.present.forall(a => used(a) <= limitOf(a))
  val authority = not(s.credit) or grantable(s.caller,s.kind)
  val remoteOwnOnly = s.remoteTurns.subseteq(s.remoteStarted)
  val depthOne = s.present.forall(a =>
    s.ancestors.get(a).forall(starter => s.subagentParent.get(starter) < 0))
  val permissionCap = s.present.exclude(s.archived).forall(a => underParent(a, s.modes.get(a)))
  val safety = budget and authority and remoteOwnOnly and depthOne and permissionCap
  run rememberedSessionTest = init.then(request(0,"start",0)).then(allow(true,"session")).then(start(1))
    .then(request(0,"start",0)).expect(s.credit and not(s.pending) and safety)
  run rememberedWorkspaceTest = init.then(request(0,"start",0)).then(allow(true,"workspace")).then(start(1))
    .then(request(1,"start",0)).expect(s.credit and not(s.pending) and safety)
  run outsideChainAsksTest = init.then(worker(1)).then(request(0,"turn",1)).then(allow(true,"session"))
    .expect(s.pending and not(s.credit) and safety)
  run sixthRefusedTest = init.then(request(0,"start",0)).then(allow(true,"session")).then(start(1))
    .then(request(0,"start",0)).then(start(2)).then(request(0,"start",0)).then(start(3))
    .then(request(0,"start",0)).then(start(4)).then(request(0,"start",0)).then(start(5))
    .then(request(0,"start",0)).then(start(6)).expect(s.refused and not(s.present.contains(6)) and safety)
  run nestedBudgetTest = init.then(request(0,"start",0)).then(allow(true,"workspace")).then(start(1))
    .then(request(1,"start",0)).then(start(2)).then(request(1,"start",0)).then(start(3))
    .then(request(1,"start",0)).then(start(4)).then(request(1,"start",0)).then(start(5))
    .then(request(1,"start",0)).then(start(6)).expect(s.refused and used(0) == 5 and safety)
  run raisedHostDefaultTest = init.then(raiseHostLimit).expect(limitOf(0) == 6 and safety)
  run pauseFreesSlotTest = init.then(request(0,"start",0)).then(allow(true,"session")).then(start(1))
    .then(request(1,"settings",0)).expect(used(0) == 0 and s.pending and safety)
  run workersDoNotCountTest = init.then(worker(1)).then(worker(2)).expect(used(0) == 0 and safety)
  run subagentUsesNeitherGrantNorBudgetTest = init.then(subagentStart(0,1,0)).then(subagentStart(0,2,0))
    .expect(s.present.contains(1) and s.present.contains(2) and s.approvals == 0 and used(0) == 0 and safety)
  run subagentCannotRaiseModeTest = init.then(subagentStart(0,1,1))
    .expect(s.refused and not(s.present.contains(1)) and safety)
  run subagentCannotSpawnTest = init.then(subagentStart(0,1,0)).then(subagentStart(1,2,0))
    .expect(s.refused and not(s.present.contains(2)) and safety)
  run workspaceGrantDoesNotLetSubagentStartTest = init.then(request(0,"start",2))
    .then(allow(true,"workspace")).then(start(2)).then(subagentStart(0,1,0))
    .then(request(1,"start",3)).expect(s.refused and not(s.pending) and not(s.credit) and safety)
  run parentInterruptLeavesSubagentTest = init.then(subagentStart(0,1,0)).then(stop(0))
    .expect(s.running == Set(1) and safety)
  run parentArchiveWaitsForSubagentTest = init.then(subagentStart(0,1,0)).then(stop(0)).then(archiveParent(0))
    .expect(s.refused and s.running == Set(1) and s.archived == Set())
    .then(stop(1)).then(archiveParent(0)).then(subagentSend(1)).expect(s.refused and s.running == Set() and s.archived == Set(0) and safety)
  run parentTighteningCapsAllSubagentsTest = init.then(setPermissionMode(0,4))
    .then(subagentStart(0,1,4)).then(subagentStart(0,2,3)).then(subagentStart(0,3,0))
    .then(stop(2)).then(setPermissionMode(0,1))
    .expect(s.modes.get(1) == 1 and s.modes.get(2) == 1 and s.modes.get(3) == 0 and safety)
    .then(setPermissionMode(2,4)).expect(s.refused and safety)
    .then(setPermissionMode(0,4)).then(subagentSend(2))
    .expect(not(s.refused) and s.running.contains(2) and s.modes.get(2) == 1 and safety)
  run unarchiveRecapsSubagentTest = init.then(setPermissionMode(0,4)).then(subagentStart(0,1,4))
    .then(stop(1)).then(archiveParent(1)).then(setPermissionMode(0,0))
    .expect(s.modes.get(1) == 4 and safety)
    .then(unarchiveCapped(1)).expect(s.modes.get(1) == 0 and safety)
  run onlyUserGrantsTest = init.then(request(0,"start",0)).then(allow(false,"workspace")).expect(s.pending and not(s.credit) and safety)
  run userOnlyRefusedTest = init.then(request(0,"approve",0)).expect(s.refused and not(s.credit) and not(s.pending) and safety)
  run remoteUncappedTest = init.then(remoteStart(1)).then(remoteStart(2)).then(remoteStart(3))
    .then(remoteStart(4)).then(remoteStart(5)).then(remoteStart(6))
    .expect(s.present.contains(6) and used(0) == 0 and safety)
  run remoteTurnsOwnOnlyTest = init.then(remoteStart(1)).then(remoteAct("turn",1)).then(remoteAct("turn",0))
    .expect(s.refused and not(s.pending) and s.remoteTurns == Set(1) and safety)
  run remoteUserOnlyRefusedTest = init.then(remoteStart(1)).then(remoteAct("settings",1))
    .expect(s.refused and s.uses == 0 and safety)
  run restartKeepsGrantTest = init.then(request(0,"start",0)).then(allow(true,"session")).then(restart)
    .then(request(0,"start",0)).expect(s.credit and not(s.pending) and safety)
}


// ForkSession reads the parent mode from the commit fold; preparation supplies the destination's refusals.
module fork_permission_mode {
  type State = { parentMode: str, childMode: str, rejected: bool }
  var s: State

  val fxRefusals = Set("plan", "auto-edits")

  action init = s' = { parentMode: "supervised", childMode: "", rejected: false }
  action setMode(mode: str): bool = s' = { ...s, parentMode: mode }
  action fork(refusedModes: Set[str]): bool =
    if (refusedModes.contains(s.parentMode))
      s' = { ...s, rejected: true }
    else
      s' = { ...s, childMode: s.parentMode, rejected: false }

  run planForkRefusedTest = init.then(setMode("plan")).then(fork(fxRefusals))
    .expect(s.rejected and s.childMode == "")
  run autoEditsForkRefusedTest = init.then(setMode("auto-edits")).then(fork(fxRefusals))
    .expect(s.rejected and s.childMode == "")
  run compatibleForkInheritsLatestModeTest = init.then(setMode("plan")).then(setMode("auto")).then(fork(fxRefusals))
    .expect(not(s.rejected) and s.childMode == "auto")
}

// Content-free durable metadata, serialized with Share publication and Fork creation (ENG-1278).
module shared_memory_privacy {
  type State = {
    fenced: Set[int], shared: Set[int], published: Set[int], previouslyShared: Set[int], opened: Set[int],
    resultStates: Set[int], resultText: Set[int], controlReceipts: Set[int], descriptionAuthor: int, declineAuthor: int,
    enabled: bool, childExists: bool, childHasAncestor: bool, childContextContainsLesson: bool, refused: bool
  }
  var s: State
  def lineage(id: int): Set[int] = if (id == 1 and s.childHasAncestor) Set(0, 1) else Set(id)
  def protected = if (s.fenced.contains(1)) s.fenced.union(lineage(1)) else s.fenced
  def safety = protected.intersect(s.shared) == Set()
    and protected.intersect(s.published) == Set()
    and s.opened.subseteq(s.fenced)
    and s.resultText.subseteq(s.fenced.intersect(s.resultStates))
    and (not(s.childContextContainsLesson) or s.fenced.contains(1))

  action init = s' = {
    fenced: Set(), shared: Set(), published: Set(), previouslyShared: Set(), opened: Set(), enabled: true,
    resultStates: Set(), resultText: Set(), controlReceipts: Set(), descriptionAuthor: -1, declineAuthor: -1,
    childExists: false, childHasAncestor: false, childContextContainsLesson: false, refused: false
  }

  action expose(id: int, nonempty: bool): bool =
    if (not(s.enabled) or s.previouslyShared.intersect(lineage(id)) != Set() or (id == 1 and not(s.childExists)))
      s' = { ...s, refused: true }
    else if (not(nonempty)) s' = { ...s, refused: false }
    else s' = { ...s, fenced: s.fenced.union(Set(id)), opened: s.opened.union(Set(id)), refused: false }

  // `targets` is the effective session coverage at commit, including graph expansion.
  action share(targets: Set[int]): bool =
    if (protected.intersect(targets) != Set() or (targets.contains(1) and not(s.childExists)))
      s' = { ...s, refused: true }
    else s' = { ...s, shared: s.shared.union(targets), published: s.published.union(targets),
      previouslyShared: s.previouslyShared.union(targets), refused: false }

  // An expired publication can be revived by the Host clock; membership expands the publication itself.
  action expire = s' = { ...s, shared: Set() }
  action expand(id: int): bool =
    if (protected.contains(id)) s' = { ...s, refused: true }
    else s' = { ...s, published: s.published.union(Set(id)),
      previouslyShared: s.previouslyShared.union(Set(id)), refused: false }
  action rollbackClock = s' = { ...s, shared: s.published }
  action revoke(id: int): bool = s' = { ...s, shared: s.shared.exclude(Set(id)),
    published: s.published.exclude(Set(id)) }
  action fork = all {
    not(s.childExists),
    s' = { ...s, childExists: true, childHasAncestor: true, childContextContainsLesson: s.fenced.contains(0),
      fenced: if (s.fenced.contains(0)) s.fenced.union(Set(1)) else s.fenced }
  }
  action startChild = all {
    not(s.childExists),
    s' = { ...s, childExists: true, childHasAncestor: true, refused: false }
  }
  action transfer =
    if (s.fenced.contains(0) and s.previouslyShared.intersect(lineage(1)) != Set())
      s' = { ...s, refused: true }
    else s' = { ...s, childExists: true, refused: false,
      childContextContainsLesson: s.childContextContainsLesson or s.fenced.contains(0),
      fenced: if (s.fenced.contains(0)) s.fenced.union(Set(1)) else s.fenced }
  action handover = transfer
  action watch(hasLeadTurns: bool): bool = if (hasLeadTurns) transfer else s' = s
  def crossSessionRefused(source: int, recipient: int): bool =
    source != recipient and s.fenced.contains(source) and s.previouslyShared.intersect(lineage(recipient)) != Set()

  action readSession(source: int, recipient: int, content: bool): bool =
    if (crossSessionRefused(source, recipient)) s' = { ...s, refused: true }
    else if (content and s.fenced.contains(source))
      s' = { ...s, refused: false, fenced: s.fenced.union(Set(recipient)), opened: s.opened.union(Set(recipient)) }
    else s' = { ...s, refused: false }

  action controlSession(source: int, recipient: int): bool =
    s' = { ...s, refused: crossSessionRefused(source, recipient) }

  // 3 stands for a restricted recipient (external Starter lineage or Inspector). Only a nonempty attributed copy can carry a fence.
  def deniedIngress(source: int, recipient: int, hasText: bool): bool =
    hasText and source != recipient and s.fenced.contains(source) and
      (recipient == 3 or crossSessionRefused(source, recipient))

  def delivered(source: int, recipient: int, hasText: bool): State = {
    val copiesPrivate = hasText and s.fenced.contains(source) and not(deniedIngress(source, recipient, hasText))
    { ...s, refused: false, resultStates: s.resultStates.union(Set(recipient)),
      resultText: if (copiesPrivate) s.resultText.union(Set(recipient)) else s.resultText,
      fenced: if (copiesPrivate) s.fenced.union(Set(recipient)) else s.fenced }
  }

  // Local Start, Send, Steer and queue edits share the writer. A no-op edit writes only a receipt.
  action dispatchControl(source: int, recipient: int, id: int, changes: bool, hasContent: bool): bool = {
    if (source >= 0 and crossSessionRefused(recipient, source)) s' = { ...s, refused: true }
    else if (s.controlReceipts.contains(id)) s' = { ...s, refused: false }
    else if (changes and deniedIngress(source, recipient, hasContent)) s' = { ...s, refused: true }
    else {
      val deliveredState = if (changes) delivered(source, recipient, hasContent) else { ...s, refused: false }
      s' = { ...deliveredState, controlReceipts: s.controlReceipts.union(Set(id)) }
    }
  }

  // Projected deliveries retain safe assignment/review state even if their text cannot travel.
  action deliverResult(source: int, recipient: int, hasText: bool): bool = s' = delivered(source, recipient, hasText)
  action describe(source: int): bool = s' = { ...s, descriptionAuthor: source }
  action deliverDescription(recipient: int): bool = deliverResult(s.descriptionAuthor, recipient, true)
  action decline(author: int): bool = s' = { ...s, declineAuthor: author }
  action deliverDecline(recipient: int): bool = deliverResult(s.declineAuthor, recipient, true)

  // Owner input does not transfer a fence, but the generated brief can still copy the Navigator title.
  action startNavigatorLead(fromNavigator: bool, includesNavigatorTitle: bool): bool = all {
    not(s.childExists),
    val copiesPrivate = (fromNavigator or includesNavigatorTitle) and s.fenced.contains(0)
    if (copiesPrivate and s.previouslyShared.intersect(Set(0, 1)) != Set()) s' = { ...s, refused: true }
    else s' = { ...s, childExists: true, childHasAncestor: true, childContextContainsLesson: copiesPrivate,
      fenced: if (copiesPrivate) s.fenced.union(Set(1)) else s.fenced, refused: false }
  }

  action disable = s' = { ...s, enabled: false }
  action restart = s' = { ...s, opened: Set() }

  run emptyDoesNotFenceTest = init.then(expose(0, false)).then(share(Set(0)))
    .expect(not(s.refused) and s.fenced == Set() and safety)
  run shareWinsExposureTest = init.then(share(Set(0))).then(revoke(0)).then(expose(0, true))
    .expect(s.refused and s.opened == Set() and safety)
  run exposureWinsExpansionTest = init.then(expose(0, true)).then(fork).then(disable).then(restart)
    .then(share(Set(1)))
    .expect(s.refused and s.fenced == Set(0, 1) and safety)
  run expiryAloneCannotAuthorizeExpansionTest = init.then(share(Set(2))).then(expire)
    .then(expose(0, true)).then(expand(0)).then(rollbackClock)
    .expect(s.refused and s.shared == Set(2) and safety)
  run privateHandoverFencesSuccessorTest = init.then(expose(0, true)).then(handover).then(share(Set(1)))
    .expect(s.refused and s.fenced == Set(0, 1) and safety)
  run handoverCannotReusePreviouslySharedSuccessorTest = init.then(fork).then(share(Set(1))).then(revoke(1))
    .then(expose(0, true)).then(handover)
    .expect(s.refused and not(s.childContextContainsLesson) and safety)
  run watchCopyFencesNavigatorTest = init.then(expose(0, true)).then(watch(true)).then(share(Set(1)))
    .expect(s.refused and s.fenced == Set(0, 1) and safety)
  run watchWithoutLeadTurnsDoesNotFenceTest = init.then(fork).then(expose(0, true)).then(watch(false))
    .then(share(Set(1))).expect(not(s.refused) and s.fenced == Set(0) and safety)
  run preExposureForkPinsContextTest = init.then(fork).then(expose(0, true)).then(share(Set(1)))
    .expect(not(s.refused) and not(s.childContextContainsLesson) and safety)
  run historicalStarterPrecludesExposureTest = init.then(share(Set(0))).then(revoke(0))
    .then(startChild).then(expose(1, true)).expect(s.refused and s.fenced == Set() and safety)
  run shareOfParentPrecludesExposureTest = init.then(fork).then(share(Set(0))).then(expose(1, true))
    .expect(s.refused and s.fenced == Set() and safety)
  run descendantExposureBlocksStarterShareTest = init.then(startChild).then(expose(1, true))
    .then(restart).then(share(Set(0))).expect(s.refused and s.fenced == Set(1) and safety)
    .then(share(Set(2))).expect(not(s.refused) and safety)
  run descendantExposureBlocksExpansionAfterExpiryTest = init.then(share(Set(2))).then(expire)
    .then(fork).then(expose(1, true)).then(expand(0)).then(rollbackClock)
    .expect(s.refused and s.shared == Set(2) and s.fenced == Set(1) and safety)
  run shareFirstWithholdsFencedReadAndControlTest = init.then(expose(0, true))
    .then(share(Set(2))).then(revoke(2)).then(readSession(0, 2, true))
    .expect(s.refused and s.fenced == Set(0)).then(controlSession(0, 2)).expect(s.refused and safety)
  run historicalAncestorWithholdsFencedReadAndControlTest = init.then(share(Set(0))).then(revoke(0))
    .then(startChild).then(expose(2, true)).then(readSession(2, 1, true))
    .expect(s.refused and s.fenced == Set(2)).then(controlSession(2, 1)).expect(s.refused and safety)
  run fencedReadFirstPreventsShareTest = init.then(expose(0, true)).then(readSession(0, 2, true))
    .expect(not(s.refused) and s.fenced == Set(0, 2)).then(share(Set(2))).expect(s.refused and safety)
  run metadataAndControlDoNotTransferFenceTest = init.then(expose(0, true)).then(readSession(0, 2, false))
    .then(controlSession(0, 2)).then(share(Set(2))).expect(not(s.refused) and s.fenced == Set(0) and safety)
  run sharedLeadStillHearsClaimStateTest = init.then(expose(0, true)).then(share(Set(2)))
    .then(deliverResult(0, 2, true)).expect(s.resultStates.contains(2) and s.resultText == Set() and safety)
  run questionOnlyWatchCanFenceNavigatorTest = init.then(startChild).then(expose(0, true))
    .then(deliverResult(0, 1, true)).then(restart).then(share(Set(1)))
    .expect(s.refused and s.resultText.contains(1) and safety)
  run steerWithContentFencesBeforeReceiptAndShareTest = init.then(startChild).then(expose(0, true))
    .then(dispatchControl(0, 1, 0, true, true)).then(restart).then(share(Set(1)))
    .expect(s.refused and s.resultText == Set(1) and s.controlReceipts == Set(0) and safety)
  run historicalShareRefusesQueueEditWithoutReceiptTest = init.then(expose(0, true))
    .then(share(Set(2))).then(revoke(2)).then(dispatchControl(0, 2, 0, true, true))
    .expect(s.refused and s.resultStates == Set() and s.controlReceipts == Set() and safety)
  run unchangedQueueEditAndOwnerEditDoNotTransferFenceTest = init.then(expose(0, true))
    .then(share(Set(2))).then(dispatchControl(0, 2, 0, false, true))
    .expect(not(s.refused) and s.resultStates == Set() and s.controlReceipts == Set(0) and safety)
    .then(dispatchControl(-1, 2, 1, true, true))
    .expect(not(s.refused) and s.resultText == Set() and s.resultStates == Set(2) and safety)
  run retryDoesNotRedeliverAfterSourceExposureTest = init.then(dispatchControl(0, 2, 0, true, true))
    .then(expose(0, true)).then(share(Set(2))).then(dispatchControl(0, 2, 0, true, true))
    .expect(not(s.refused) and s.resultText == Set() and s.controlReceipts == Set(0) and safety)
  run receiptCannotBypassTargetFenceTest = init.then(dispatchControl(0, 2, 0, true, true))
    .then(expose(2, true)).then(share(Set(0))).then(dispatchControl(0, 2, 0, true, true))
    .expect(s.refused and s.controlReceipts == Set(0) and safety)
  run externalProjectionKeepsAssignmentIdsTest = init.then(describe(0)).then(expose(0, true))
    .then(deliverDescription(3)).expect(not(s.refused) and s.resultStates == Set(3) and s.resultText == Set() and safety)
  run delayedDescriptionUsesOriginalAuthorTest = init.then(describe(0)).then(expose(0, true))
    .then(disable).then(deliverDescription(2)).then(deliverResult(2, 1, true))
    .expect(s.resultText == Set(1, 2) and s.fenced == Set(0, 1, 2) and safety)
    .then(deliverResult(2, 3, true)).expect(s.resultStates.contains(3) and not(s.resultText.contains(3)) and safety)
  run contentFreeResultStillAllowsShareTest = init.then(expose(0, true)).then(deliverResult(0, 2, false))
    .then(share(Set(2))).expect(not(s.refused) and s.resultStates.contains(2) and s.resultText == Set() and safety)
  run declineRetainsStateButWithholdsReasonFromSharedNavigatorTest = init.then(decline(0))
    .then(share(Set(2))).then(expose(0, true)).then(deliverDecline(2))
    .expect(s.resultStates.contains(2) and s.resultText == Set() and safety)
  run privateDeclineFencesNavigatorButUserDeclineDoesNotTest = init.then(expose(0, true))
    .then(decline(-1)).then(deliverDecline(2)).expect(s.fenced == Set(0) and safety)
    .then(decline(0)).then(deliverDecline(2)).then(share(Set(2)))
    .expect(s.refused and s.fenced == Set(0, 2) and safety)
  run navigatorStartCommitsLeadAndFenceTogetherTest = init.then(expose(0, true))
    .then(startNavigatorLead(true, false)).then(restart).then(share(Set(1)))
    .expect(s.refused and s.childExists and s.childContextContainsLesson and safety)
  run navigatorStartRefusalLeavesLeadAbsentTest = init.then(expand(1)).then(revoke(1))
    .then(expose(0, true)).then(startNavigatorLead(true, false))
    .expect(s.refused and not(s.childExists) and s.fenced == Set(0) and safety)
  run explicitUserBriefDoesNotCopyNavigatorFenceTest = init.then(expose(0, true))
    .then(startNavigatorLead(false, false)).then(share(Set(1)))
    .expect(not(s.refused) and s.childExists and s.fenced == Set(0) and safety)
  run generatedUserBriefWithNavigatorTitleFencesLeadTest = init.then(expose(0, true))
    .then(startNavigatorLead(false, true)).then(share(Set(1)))
    .expect(s.refused and s.childExists and s.fenced == Set(0, 1) and safety)
  run generatedUserBriefWithNavigatorTitleRefusesPreviouslySharedLeadTest = init.then(expand(1))
    .then(revoke(1)).then(expose(0, true)).then(startNavigatorLead(false, true))
    .expect(s.refused and not(s.childExists) and s.fenced == Set(0) and safety)
}

// An argv-mode Harness keeps its process mode for the current Turn.
module argv_permission_mode {
  type State = {
    mode: int, argv: int, turn: str, clientWaiting: bool, askedHarness: bool, log: List[str]
  }
  var s: State

  val supervised = 0
  val auto = 1
  val fullAccess = 2
  def stops = s.log.select(x => x == "InterruptRequested").length()
  def answer = if (stops > 0) -1 else s.mode
  action init = s' = {
    mode: fullAccess, argv: fullAccess, turn: "idle", clientWaiting: true, askedHarness: false, log: []
  }

  action startTurn(phase: str): bool = all {
    s.turn != "working" and s.turn != "resuming",
    s' = { ...s, argv: s.mode, turn: phase, askedHarness: false, log: ["TurnStarted"] },
  }

  action setMode(mode: int): bool = {
    val stop = Set("working", "resuming").contains(s.turn) and mode < s.argv and stops == 0
    val events =
      if (mode == s.mode) []
      else if (stop) ["SessionPermissionModeChanged", "InterruptRequested"]
      else ["SessionPermissionModeChanged"]

    s' = { ...s, mode: mode, log: s.log.concat(events) }
  }

  action disconnectClient = s' = { ...s, clientWaiting: false }
  action askHarnessToStop = all {
    stops > 0 and not(s.askedHarness),
    s' = { ...s, askedHarness: true },
  }
  action harnessCancelled = all {
    s.turn == "working" and s.askedHarness,
    s' = { ...s, turn: "interrupted", log: s.log.append("TurnEnded(interrupted)") },
  }

  run tighteningStopsBeforeReopeningTest = init.then(startTurn("working")).then(setMode(supervised))
    .expect(s.argv == fullAccess and s.mode == supervised and answer == -1
      and s.log == ["TurnStarted", "SessionPermissionModeChanged", "InterruptRequested"])
    .then(disconnectClient).then(askHarnessToStop)
    .then(harnessCancelled).expect(not(s.clientWaiting) and s.log[3] == "TurnEnded(interrupted)")
    .then(startTurn("working")).expect(s.argv == supervised)

  run turningDownADeferredLooseningDoesNotStopTest = init.then(setMode(supervised))
    .then(startTurn("resuming")).then(setMode(fullAccess)).then(setMode(auto))
    .expect(s.argv == supervised and answer == auto and stops == 0)

  run restoredSupervisedPolicyDoesNotStopTest = init.then(setMode(supervised))
    .then(startTurn("working")).then(setMode(auto)).then(setMode(supervised))
    .expect(s.argv == supervised and answer == supervised and stops == 0)

  run repeatedTighteningRecordsOneStopTest = init.then(startTurn("working")).then(setMode(auto))
    .then(setMode(supervised))
    .expect(stops == 1)
}

/**
 * Schedules (ADR 0145, ENG-1512): one Schedule's firings on the folded log over abstract minutes.
 * `OCC` holds a DST morning's 01:59 EST and 03:00 EDT one elapsed minute apart (69, 70).
 */
module schedules {
  // One Schedule in this instance; Auto adds its occurrence to that implicit Schedule id.
  type FiringId = Auto(int) | Manual(str)
  type State = {
    oneOff: bool, state: str, next: int, lastAuto: int, failures: int, working: Set[FiringId], clock: int,
    fired: List[int], attempts: List[int], skipped: List[str], manual: List[str],
    receipts: Set[str], lateness: int,
    once: int, end: int, widened: bool, reopened: int,
    stage: FiringId -> str, boot: Set[FiringId], deliveries: List[FiringId],
    issued: Set[FiringId], outcomes: List[FiringId], cleared: Set[FiringId],
    pausedBy: str, invalid: bool, sentBy: Set[str], liftedBy: Set[str], ownSession: bool,
    replacedUnasked: bool,
  }
  var s: State

  val OCC = Set(10, 69, 70, 130, 135, 300)
  val ONCE = Set(40)
  val FLOOR = 5
  val GRACE = 30
  val LIMIT = 3
  val HORIZON = 400
  val CMDS = Set("a", "b", "c")
  val NO_END = 1000
  val ENDS = Set(70, 140, NO_END)
  val ONCES = Set(40, 200)
  /**
   * Who acts: the user, the maker, another session in the maker's Starter chain, or another chain
   * through the Workspace Grant.
   */
  val CALLERS = Set("user", "maker", "chain", "other")
  /** Change, resume and run now send the message; an own-session one is its session's (V-334). */
  def sends(by: str): bool = by == "user" or by == "maker" or (by == "chain" and not(s.ownSession))

  def maxi(a: int, b: int): int = if (a > b) a else b
  /** The rule's times up to `end`: a one-off's instant, or the repeating occurrences. */
  def occIn(once: int, end: int): Set[int] = (if (s.oneOff) Set(once) else OCC).filter(o => o <= end)
  def occ = occIn(s.once, s.end)
  def firstIn(times: Set[int], t: int): int = times.filter(o => o >= t).fold(-1, (m, o) => if (m < 0 or o < m) o else m)
  def firstFrom(t: int): int = firstIn(occ, t)
  def latestUpTo(from: int, t: int): int = occ.filter(o => o >= from and o <= t).fold(-1, maxi)
  def missedBefore(from: int, latest: int): int = occ.filter(o => o >= from and o < latest).size()
  /** The next firing from now, never inside the floor after the last automatic attempt. */
  def nextAfterIn(times: Set[int], now: int): int =
    firstIn(times, maxi(now + 1, if (s.lastAuto < 0 or s.oneOff) 0 else s.lastAuto + FLOOR))
  def nextAfter(now: int): int = nextAfterIn(occ, now)

  action start(oneOff: bool): bool = startAs(oneOff, false)
  action startAs(oneOff: bool, ownSession: bool): bool = s' = {
    oneOff: oneOff, state: "active", next: if (oneOff) 40 else 10, lastAuto: -1, failures: 0,
    working: Set(), clock: 0, fired: [], attempts: [], skipped: [], manual: [], receipts: Set(),
    lateness: 0, once: 40, end: NO_END, widened: false, reopened: 0,
    stage: Map(), boot: Set(), deliveries: [], issued: Set(), outcomes: [], cleared: Set(),
    pausedBy: "", invalid: false, sentBy: Set(), liftedBy: Set(), ownSession: ownSession,
    replacedUnasked: false,
  }
  action init = {
    nondet oneOff = Set(true, false).oneOf()
    nondet ownSession = Set(true, false).oneOf()
    startAs(oneOff, ownSession)
  }

  /** Time passes; a sleeping Host may miss several occurrences at once. */
  action tick = all {
    s.clock < HORIZON,
    nondet t = (s.clock + 1).to(s.clock + 90).oneOf()
    s' = { ...s, clock: t },
  }

  // Engine work may outlive the Schedule. A cleared id is terminal even with later delivery evidence.
  def engineTurns = s.stage.keys()
  def pending = engineTurns.exclude(s.cleared)
  def without(o: FiringId): FiringId -> str = pending.exclude(Set(o)).mapBy(k => s.stage.get(k))
  def stoppedOr(state: str): str = if (state == "active" and s.next < 0) "done" else state

  /**
   * The timer's pass: the latest due occurrence is handed off once inside grace, else skipped.
   * `working` is any session the Schedule started, so a skip never hides one still Working, and
   * an unsettled handoff blocks the next occurrence as a Working session does. The checks hold
   * inside the Engine's commit that admits the Turn and commits the handoff with it.
   */
  action wake(refused: bool): bool = {
    val latest = latestUpTo(s.next, s.clock)
    val kind =
      if (s.clock - latest > GRACE) "missed"
      else if (s.working.size() > 0 or pending.size() > 0) "overlap"
      else if (refused or s.widened) "failed"
      else "handed"
    val id = Auto(latest)
    val attempted = kind == "handed" or kind == "failed"
    val failures = if (kind == "failed") s.failures + 1 else s.failures
    val following = if (s.oneOff) -1 else firstFrom(maxi(s.clock + 1, latest + FLOOR))
    val state =
      if (failures >= LIMIT) "paused"
      else if (following < 0 and kind != "handed") "done"
      else "active"
    all {
      s.state == "active", s.next >= 0, s.next <= s.clock, not(s.invalid),
      s' = { ...s,
        state: state,
        pausedBy: if (state == "paused") "failures" else s.pausedBy,
        next: if (state == "active") following else -1,
        lastAuto: if (attempted) latest else s.lastAuto,
        failures: failures,
        working: if (kind == "handed") s.working.union(Set(id)) else s.working,
        issued: s.issued.union(Set(id)),
        outcomes: if (kind == "handed") s.outcomes else s.outcomes.append(id),
        stage: if (kind == "handed") s.stage.put(id, "admitted") else s.stage,
        attempts: if (attempted) s.attempts.append(latest) else s.attempts,
        skipped: if (attempted) s.skipped else s.skipped.append(kind),
        lateness: if (kind == "handed") maxi(s.lateness, s.clock - latest) else s.lateness,
      },
    }
  }

  /** An acknowledgement from the Harness or a committed successful send, not Turn admission. */
  def proved(id: FiringId): bool = Set("delivered", "started", "completed").contains(s.stage.get(id))
  def live(id: FiringId): bool = engineTurns.contains(id) and not(s.boot.contains(id))

  /** The Engine commits its opening receipt, even when the later send will fail. */
  action openHarness(id: FiringId): bool = all {
    live(id), s.stage.get(id) == "admitted", s' = { ...s, stage: s.stage.put(id, "opening") },
  }
  /** Actual Harness result. The durable evidence is still only opening until a later commit. */
  action send(id: FiringId, submitted: bool): bool = all {
    live(id), s.stage.get(id) == "opening",
    s' = { ...s, stage: s.stage.put(id, if (submitted) "sent" else "notSubmitted"),
      deliveries: if (submitted) s.deliveries.append(id) else s.deliveries },
  }
  action receipt(id: FiringId): bool = all {
    live(id), s.stage.get(id) == "sent", s' = { ...s, stage: s.stage.put(id, "delivered") },
  }
  /** Harness execution evidence can commit before its delivery receipt. */
  action started(id: FiringId): bool = all {
    live(id), s.stage.get(id) == "sent", s' = { ...s, stage: s.stage.put(id, "started") },
  }
  action endWorking(id: FiringId): bool = all {
    s.working.contains(id),
    not(engineTurns.contains(id)) or Set("sent", "started", "delivered").contains(s.stage.get(id)),
    s' = { ...s, working: s.working.exclude(Set(id)),
      stage: if (engineTurns.contains(id)) s.stage.put(id, "completed") else s.stage },
  }
  action finishTurn = { nondet id = s.working.oneOf(); endWorking(id) }
  /** A terminal failure (including a queued Turn cancelled before send) committed before settlement. */
  action failTurn(id: FiringId): bool = all {
    live(id), Set("admitted", "opening", "notSubmitted").contains(s.stage.get(id)),
    s' = { ...s, stage: s.stage.put(id, "failed"), working: s.working.exclude(Set(id)) },
  }

  /** Settle only this id. An interrupted firing neither increments nor resets the failure count. */
  action settle(id: FiringId): bool = {
    val kind = if (proved(id)) "fired" else if (s.stage.get(id) == "failed") "failed" else "interrupted"
    val failures = if (kind == "failed") s.failures + 1 else if (kind == "fired") 0 else s.failures
    val paused = failures >= LIMIT and s.state == "active"
    val remaining = without(id)
    all {
      pending.contains(id), kind != "interrupted" or s.boot.contains(id),
      s' = { ...s, stage: remaining, boot: s.boot.exclude(Set(id)), failures: failures,
        outcomes: s.outcomes.append(id),
        state: if (paused) "paused" else if (remaining.keys().size() == 0) stoppedOr(s.state) else s.state,
        next: if (paused) -1 else s.next,
        fired: match id { | Auto(o) => if (kind == "fired") s.fired.append(o) else s.fired | _ => s.fired },
        skipped: if (kind == "interrupted") s.skipped.append(kind) else s.skipped,
      },
    }
  }

  /** ADR 0004: boot seals admitted firings, including queued ones. Recovery can settle, never send. */
  action crash = s' = { ...s, boot: engineTurns, working: Set() }

  /** A change with the caller's command id; a seen id replays its receipt and changes nothing. */
  action request(cmd: str, change: State): bool = all {
    not(s.receipts.contains(cmd)),
    s' = { ...change, receipts: s.receipts.union(Set(cmd)) },
  }
  action replay(cmd: str): bool = all { s.receipts.contains(cmd), s' = s }

  /** A Schedule the pass can't evaluate (a poisoned row) pauses as invalid; it never fires or spins. */
  action poison = all { not(s.invalid), s' = { ...s, invalid: true } }
  action pauseInvalid = all {
    s.invalid, s.state == "active",
    s' = { ...s, state: "paused", next: -1, pausedBy: "invalid" },
  }

  /**
   * Anyone who sees the Schedule may pause it; the user's pause is the user's to lift, and takes
   * over a pause made for another reason.
   */
  action pause(cmd: str, by: str): bool = all {
    s.state == "active" or (by == "user" and s.state == "paused" and s.pausedBy != "user"),
    request(cmd, { ...s, state: "paused", next: -1, pausedBy: if (by == "user") "user" else "requested" }),
  }
  /** Only the user lifts the user's pause: resume and run now are refused to every agent. */
  def mayLift(by: str): bool = sends(by) and (s.state != "paused" or s.pausedBy != "user" or by == "user")
  def sent(by: str, lifts: bool): State = { ...s,
    sentBy: s.sentBy.union(Set(by)),
    liftedBy: if (lifts and s.state == "paused" and s.pausedBy == "user") s.liftedBy.union(Set(by)) else s.liftedBy,
  }
  /** A rule with no time left is refused (ScheduleTimeInvalid): an active Schedule always has a next. */
  action resume(cmd: str, by: str): bool = {
    val following = nextAfter(s.clock)
    all {
      s.state == "paused", not(s.invalid), mayLift(by),
      following >= 0,
      request(cmd, { ...sent(by, true), state: "active", failures: 0, next: following, pausedBy: "" }),
    }
  }
  def userPaused: bool = s.state == "paused" and s.pausedBy == "user"
  /**
   * While the user's pause stands, an agent's cancel of it, and any create, or change that could make
   * another Schedule do its work, in its maker's chain commits only when the user allowed that very call (`asked`), a remembered Grant or not (V-508).
   */
  def mayReplace(by: str, asked: bool): bool = by == "user" or asked or not(userPaused)
  def replacing(by: str, asked: bool): State =
    { ...s, replacedUnasked: s.replacedUnasked or (userPaused and by != "user" and not(asked)) }
  action cancel(cmd: str, by: str, asked: bool): bool = all {
    s.state != "cancelled", mayReplace(by, asked),
    // ScheduleCancelled.clearedFiringIds in the deletion commit. No Engine Stop is part of it.
    request(cmd, { ...replacing(by, asked), state: "cancelled", next: -1, cleared: pending }),
  }
  /** Another Schedule made beside this one, itself not modelled; `other` is outside the maker's chain. */
  action createAnother(cmd: str, by: str, asked: bool): bool = all {
    by == "other" or mayReplace(by, asked),
    request(cmd, if (by == "other") s else replacing(by, asked)),
  }
  /**
   * A change of another Schedule; `alters` when it gives it another message, time, zone or target,
   * or reopens a done one. Any other change replaces nothing and asks no more than before.
   */
  action changeAnother(cmd: str, by: str, asked: bool, alters: bool): bool = all {
    by == "other" or not(alters) or mayReplace(by, asked),
    request(cmd, if (by == "other" or not(alters)) s else replacing(by, asked)),
  }
  /** Run now: manual, so no overlap check and no move of the next firing; failures still count. */
  action runNow(cmd: str, refusedByPolicy: bool, by: str): bool = {
    val id = Manual(cmd)
    val refused = refusedByPolicy or s.widened
    val failures = if (refused) s.failures + 1 else s.failures
    val paused = refused and failures >= LIMIT and s.state == "active"
    all {
      s.state != "cancelled", not(s.invalid), mayLift(by),
      request(cmd, { ...sent(by, true),
        failures: failures,
        pausedBy: if (paused) "failures" else s.pausedBy,
        state: if (paused) "paused" else s.state,
        next: if (paused) -1 else s.next,
        working: if (refused) s.working else s.working.union(Set(id)),
        stage: if (refused) s.stage else s.stage.put(id, "admitted"),
        issued: s.issued.union(Set(id)),
        outcomes: if (refused) s.outcomes.append(id) else s.outcomes,
        manual: if (refused) s.manual else s.manual.append(cmd),
      }),
    }
  }

  /**
   * An edit of the time: a one-off's instant, or an end. Refused when it leaves an active
   * Schedule nothing past the floor after its last firing; one that makes a done Schedule active
   * again is held to the agent limit, as a resume is.
   */
  action change(cmd: str, once: int, end: int, limitReached: bool, by: str): bool = {
    val times = occIn(once, end)
    val following = nextAfterIn(times, s.clock)
    val reopening = s.state == "done" and following >= 0
    all {
      s.state != "cancelled", sends(by),
      firstIn(times, s.clock + 1) >= 0,
      not(s.state == "active" and following < 0),
      not(reopening and limitReached),
      request(cmd, { ...sent(by, false),
        once: once,
        end: end,
        state: if (reopening) "active" else s.state,
        failures: if (reopening) 0 else s.failures,
        next: if (s.state == "active" or reopening) following else s.next,
        reopened: if (reopening) s.reopened + 1 else s.reopened,
      }),
    }
  }

  /** The own session's permission mode moves above, or back within, the one frozen at creation. */
  action widen = all { not(s.widened), s' = { ...s, widened: true } }
  action narrow = all { s.widened, s' = { ...s, widened: false } }

  action step = any {
    tick,
    finishTurn,
    crash,
    all { engineTurns.size() > 0, nondet o = engineTurns.oneOf() any { openHarness(o), send(o, true), send(o, false), started(o), receipt(o), failTurn(o), settle(o) } },
    widen,
    narrow,
    poison,
    pauseInvalid,
    nondet cmd = CMDS.oneOf()
    nondet once = ONCES.oneOf()
    nondet end = ENDS.oneOf()
    nondet limitReached = Set(true, false).oneOf()
    nondet by = CALLERS.oneOf()
    change(cmd, once, end, limitReached, by),
    nondet refused = Set(true, false).oneOf()
    nondet by = CALLERS.oneOf()
    any { wake(refused), nondet cmd = CMDS.oneOf() runNow(cmd, refused, by) },
    nondet cmd = CMDS.oneOf()
    nondet by = CALLERS.oneOf()
    nondet asked = Set(true, false).oneOf()
    nondet alters = Set(true, false).oneOf()
    any {
      pause(cmd, by), resume(cmd, by), cancel(cmd, by, asked), createAnother(cmd, by, asked),
      changeAnother(cmd, by, asked, alters), replay(cmd),
    },
    s' = s,
  }

  def distinct(l: List[int]): bool = l.indices().forall(i => l.indices().forall(j => i == j or l[i] != l[j]))
  val oneFiringPerOccurrence = distinct(s.fired)
  val floorHolds = s.attempts.indices().forall(i => i == 0 or s.attempts[i] - s.attempts[i - 1] >= FLOOR)
  val graceHolds = s.lateness <= GRACE
  val runNowOnce = s.manual.indices().forall(i => s.manual.indices().forall(j => i == j or s.manual[i] != s.manual[j]))
  val pausedAtLimit = s.state == "active" implies s.failures < LIMIT
  /** A one-off fires once per time it is given: once, and once more after each edit reopens it. */
  val oneOffOnce = s.oneOff implies s.fired.length() <= s.reopened + 1
  val stoppedHasNoNext = s.state != "active" implies s.next == -1
  /** Between a one-off's handoff and its outcome, its next firing is already gone. */
  val activeHasNext = s.state == "active" implies (s.next >= 0 or pending.size() > 0)
  def uniqueIds(ids: List[FiringId]): bool = ids.indices().forall(i => ids.indices().forall(j => i == j or ids[i] != ids[j]))
  def terminal = s.outcomes.indices().map(i => s.outcomes[i])
  val deliveredOnce = uniqueIds(s.deliveries)
  /** Every firing has exactly one disposition: pending or a unique terminal record. */
  val oneOutcome = uniqueIds(s.outcomes) and pending.intersect(terminal) == Set()
    and terminal.intersect(s.cleared) == Set() and pending.union(terminal).union(s.cleared) == s.issued
  val cancellationIsTerminal = s.state == "cancelled" implies pending == Set()
  val trueReceipt = engineTurns.forall(id => proved(id) implies s.deliveries.indices().exists(i => s.deliveries[i] == id))
  /**
   * Another Starter chain only pauses or cancels: it never changes, resumes or runs (V-321);
   * nor does the maker's chain an own-session Schedule, which is its session's (V-334).
   */
  val onlyMakerOrUserSends = not(s.sentBy.contains("other"))
    and (s.ownSession implies not(s.sentBy.contains("chain")))
  /** Only the user lifts the user's pause (V-328). */
  val userPauseIsTheUsers = s.liftedBy.subseteq(Set("user"))
  /** No agent cancels what the user paused, or makes or turns another into it, unless the user allowed it (V-508). */
  val userPauseIsNotReplaced = not(s.replacedUnasked)
  val safety = oneFiringPerOccurrence and floorHolds and graceHolds and runNowOnce and pausedAtLimit
    and oneOffOnce and stoppedHasNoNext and activeHasNext and deliveredOnce and oneOutcome and trueReceipt
    and cancellationIsTerminal and onlyMakerOrUserSends and userPauseIsTheUsers
    and userPauseIsNotReplaced

  /** Handed off at `o`: the Harness opens, the prompt is sent, and the firing is recorded. */
  action deliveredId(id: FiringId): bool = openHarness(id).then(send(id, true)).then(receipt(id)).then(settle(id))
  action delivered(o: int): bool = deliveredId(Auto(o))

  run dstMorningKeepsTheFloorTest = start(false).then(s' = { ...s, clock: 10 }).then(wake(false))
    .then(delivered(10)).then(endWorking(Auto(10))).then(s' = { ...s, clock: 69 }).then(wake(false))
    .then(delivered(69)).expect(s.fired == [10, 69] and s.next == 130)

  run missesCollapseInsideGraceTest = start(false).then(s' = { ...s, clock: 72 }).then(wake(false))
    .then(delivered(70))
    .expect(s.fired == [70] and s.next == 130 and s.skipped == [] and missedBefore(10, 70) == 2)

  run missPastGraceIsSkippedTest = start(false).then(s' = { ...s, clock: 110 }).then(wake(false))
    .expect(s.fired == [] and s.skipped == ["missed"] and s.next == 130)

  run workingSessionSkipsAsOverlapTest = start(false).then(s' = { ...s, clock: 10 }).then(wake(false))
    .then(delivered(10)).then(s' = { ...s, clock: 69 }).then(wake(false))
    .expect(s.fired == [10] and s.skipped == ["overlap"])

  run threeFailuresPauseTest = start(false).then(s' = { ...s, clock: 10 }).then(wake(true))
    .then(s' = { ...s, clock: 69 }).then(wake(true))
    .then(s' = { ...s, clock: 130 }).then(wake(true))
    .expect(s.state == "paused" and s.failures == 3 and s.next == -1 and s.attempts == [10, 69, 130])

  run runNowReplaysItsCommandTest = start(false).then(runNow("a", false, "maker")).then(deliveredId(Manual("a"))).then(endWorking(Manual("a")))
    .then(replay("a")).expect(s.manual == ["a"])
    .then(runNow("b", false, "maker")).expect(s.manual == ["a", "b"] and s.next == 10)

  run oneOffIsDoneAfterFiringTest = start(true).then(s' = { ...s, clock: 45 }).then(wake(false))
    .expect(s.state == "active" and s.next == -1 and pending == Set(Auto(40)))
    .then(delivered(40)).expect(s.state == "done" and s.fired == [40] and s.next == -1)

  run cancelReplaysAfterItIsGoneTest = start(false).then(cancel("a", "maker", false)).then(replay("a"))
    .expect(s.state == "cancelled" and s.next == -1)
  run cancelClearsAllPendingWithoutStoppingWorkTest = start(false).then(runNow("a", false, "user"))
    .then(runNow("b", false, "user")).then(openHarness(Manual("a"))).then(cancel("c", "user", false))
    .expect(s.cleared == Set(Manual("a"), Manual("b")) and pending == Set() and s.working == s.cleared)
    .then(send(Manual("a"), true)).then(receipt(Manual("a"))).then(endWorking(Manual("a")))
    .then(crash).then(replay("c")).expect(safety and s.outcomes == [] and s.deliveries == [Manual("a")])
    .then(settle(Manual("a"))).fail()
  run resumeWithNoTimeLeftIsRefusedTest = start(false).then(pause("a", "maker"))
    .then(s' = { ...s, clock: 350 }).then(resume("b", "maker")).fail()

  run skipsDontHideAWorkingSessionTest = start(false).then(s' = { ...s, clock: 10 }).then(wake(false))
    .then(delivered(10)).then(s' = { ...s, clock: 69 }).then(wake(false))
    .then(s' = { ...s, clock: 130 }).then(wake(false))
    .expect(s.fired == [10] and s.skipped == ["overlap", "overlap"])

  /** 01:59 EST fired; an end at 03:00 EDT leaves only a time inside the floor: refused. */
  run changeWithNothingPastTheFloorIsRefusedTest = start(false).then(s' = { ...s, clock: 69 })
    .then(wake(false)).then(delivered(69)).then(change("a", 40, 70, false, "maker")).fail()

  run changeReopeningADoneOneOffIsHeldToTheLimitTest = start(true).then(s' = { ...s, clock: 45 })
    .then(wake(false)).then(delivered(40)).then(change("a", 200, NO_END, true, "maker")).fail()

  run changeReopensADoneOneOffTest = start(true).then(s' = { ...s, clock: 45 }).then(wake(false))
    .then(delivered(40)).then(change("a", 200, NO_END, false, "maker"))
    .expect(s.state == "active" and s.next == 200)

  /** V-321: another Starter chain pauses or cancels, but never changes, resumes or runs. */
  run anotherChainOnlyPausesOrCancelsTest = start(false)
    .then(change("a", 40, 300, false, "other")).fail()
  run anotherChainCantRunItTest = start(false).then(runNow("a", false, "other")).fail()
  run anotherChainPausesButCantResumeTest = start(false).then(pause("a", "other"))
    .expect(s.state == "paused" and s.pausedBy == "requested")
    .then(resume("b", "other")).fail()
  run anotherChainCancelsTest = start(false).then(cancel("a", "other", false)).expect(s.state == "cancelled")

  /** V-334: the maker's chain sends a new-session Schedule, but only pauses or cancels an own-session one. */
  run theChainSendsANewSessionOneTest = start(false).then(runNow("a", false, "chain"))
    .then(change("b", 40, 300, false, "chain")).expect(s.sentBy == Set("chain"))
  run theChainCantChangeAnOwnSessionOneTest = startAs(false, true)
    .then(change("a", 40, 300, false, "chain")).fail()
  run theChainCantRunAnOwnSessionOneTest = startAs(false, true).then(runNow("a", false, "chain")).fail()
  run theChainPausesButCantResumeAnOwnSessionOneTest = startAs(false, true).then(pause("a", "chain"))
    .expect(s.state == "paused").then(resume("b", "chain")).fail()
  run theMakerRunsItsOwnSessionOneTest = startAs(false, true).then(runNow("a", false, "maker"))
    .expect(s.manual == ["a"])

  /** V-328: the user's pause is lifted by the user only; an agent's by its chain too. */
  run theUsersPauseIsTheUsersTest = start(false).then(pause("a", "user"))
    .then(resume("b", "maker")).fail()
  run theMakerCantRunAUserPausedOneTest = start(false).then(pause("a", "user"))
    .then(runNow("b", false, "maker")).fail()
  run theUsersPauseTakesOverTheMakersTest = start(false).then(pause("a", "maker"))
    .then(pause("b", "user")).expect(s.pausedBy == "user").then(resume("c", "maker")).fail()
  run theMakersPauseLeavesTheUsersTest = start(false).then(pause("a", "user"))
    .then(pause("b", "maker")).fail()
  run theUserLiftsTheirPauseTest = start(false).then(pause("a", "user")).then(resume("b", "user"))
    .expect(s.state == "active" and s.pausedBy == "" and s.liftedBy == Set("user"))
  run theMakerLiftsItsOwnPauseTest = start(false).then(pause("a", "maker")).then(resume("b", "maker"))
    .expect(s.state == "active")

  /** V-508: replacing what the user paused takes the user's Approval; anything else asks as before. */
  run anAgentCantCancelTheUsersPauseUnaskedTest = start(false).then(pause("a", "user"))
    .then(cancel("b", "maker", false)).fail()
  run anotherChainCantCancelTheUsersPauseUnaskedTest = start(false).then(pause("a", "user"))
    .then(cancel("b", "other", false)).fail()
  run theChainCantCreateBesideTheUsersPauseUnaskedTest = start(false).then(pause("a", "user"))
    .then(createAnother("b", "chain", false)).fail()
  run theMakerCantChangeAnotherIntoTheUsersPauseUnaskedTest = start(false).then(pause("a", "user"))
    .then(changeAnother("b", "maker", false, true)).fail()
  run anApprovedChangeOfAnotherCommitsTest = start(false).then(pause("a", "user"))
    .then(changeAnother("b", "maker", true, true)).expect(s.state == "paused" and safety)
  run aChangeThatReplacesNothingAsksNothingTest = start(false).then(pause("a", "user"))
    .then(changeAnother("b", "maker", false, false)).expect(s.state == "paused" and safety)
  run noChangeAsksOnceTheUserResumesTest = start(false).then(pause("a", "user")).then(resume("b", "user"))
    .then(changeAnother("c", "maker", false, true)).expect(s.state == "active" and safety)
  run anApprovedReplacementCommitsTest = start(false).then(pause("a", "user"))
    .then(createAnother("b", "maker", true)).then(cancel("c", "maker", true))
    .expect(s.state == "cancelled" and safety)
  run anotherChainCreatesUnaskedTest = start(false).then(pause("a", "user"))
    .then(createAnother("b", "other", false)).expect(s.state == "paused" and safety)
  run theMakersOwnPauseAsksNothingTest = start(false).then(pause("a", "maker"))
    .then(createAnother("b", "maker", false)).then(cancel("c", "maker", false))
    .expect(s.state == "cancelled" and safety)

  /** V-325: a Schedule the pass can't evaluate pauses as invalid and never fires. */
  run anInvalidScheduleNeverFiresTest = start(false).then(poison).then(s' = { ...s, clock: 10 })
    .then(wake(false)).fail()
  run anInvalidSchedulePausesTest = start(false).then(poison).then(pauseInvalid)
    .expect(s.state == "paused" and s.pausedBy == "invalid" and s.next == -1)
    .then(resume("a", "user")).fail()

  run widenedModeRefusesTheFiringTest = start(false).then(widen).then(s' = { ...s, clock: 10 })
    .then(wake(false)).expect(s.fired == [] and s.failures == 1)
    .then(narrow).then(s' = { ...s, clock: 69 }).then(wake(false)).then(delivered(69))
    .expect(s.fired == [69])

  run handoffBlocksTheNextOccurrenceTest = start(false).then(s' = { ...s, clock: 10 }).then(wake(false))
    .then(s' = { ...s, clock: 69 }).then(wake(false))
    .expect(s.skipped == ["overlap"] and pending == Set(Auto(10)) and s.fired == [])

  action handoffAtTen = start(false).then(s' = { ...s, clock: 10 }).then(wake(false))
  run crashBeforeAdmissionKeepsMissedFiringRuleTest = start(false).then(s' = { ...s, clock: 15 })
    .then(crash).then(wake(false)).then(delivered(10)).expect(s.deliveries == [Auto(10)])
  run crashBeforeOpeningNeverRetriesTest = handoffAtTen.then(crash).then(settle(Auto(10))).then(crash)
    .expect(s.skipped == ["interrupted"] and pending == Set() and s.deliveries == [] and s.outcomes == [Auto(10)])
  run bootCannotStartEvenAnUnopenedHandoffTest = handoffAtTen.then(crash).then(openHarness(Auto(10))).fail()
  run pendingAutomaticFiringSetsTheFloorForEditTest = start(false).then(s' = { ...s, clock: 69 })
    .then(wake(false)).then(change("a", 40, 70, false, "user")).fail()
  run pendingAutomaticFiringSetsTheFloorForResumeTest = start(false).then(s' = { ...s, clock: 69 })
    .then(wake(false)).then(pause("a", "user")).then(change("b", 40, 70, false, "user"))
    .then(resume("c", "user")).fail()
  run restartAfterOpeningIsInterruptedTest = handoffAtTen.then(openHarness(Auto(10))).then(crash)
    .then(settle(Auto(10))).expect(s.skipped == ["interrupted"] and s.failures == 0 and s.fired == [])
  run restartBeforeTheReceiptIsInterruptedTest = handoffAtTen.then(openHarness(Auto(10)))
    .then(send(Auto(10), true)).then(crash).then(settle(Auto(10)))
    .expect(s.skipped == ["interrupted"] and s.deliveries == [Auto(10)] and pending == Set())
  run restartAfterDeliveryFiresTest = handoffAtTen.then(openHarness(Auto(10))).then(send(Auto(10), true))
    .then(receipt(Auto(10))).then(crash).then(settle(Auto(10))).expect(s.fired == [10] and pending == Set())
  run restartAfterHarnessStartedFiresWithoutReceiptTest = handoffAtTen.then(openHarness(Auto(10)))
    .then(send(Auto(10), true)).then(started(Auto(10))).then(crash).then(settle(Auto(10))).expect(s.fired == [10])
  run aRejectedSendHasNoReceiptTest = handoffAtTen.then(openHarness(Auto(10)))
    .then(send(Auto(10), false)).then(receipt(Auto(10))).fail()
  run rejectedSendWithTerminalEvidenceCountsOnBootTest = handoffAtTen.then(openHarness(Auto(10)))
    .then(send(Auto(10), false)).then(failTurn(Auto(10))).then(crash).then(settle(Auto(10)))
    .expect(s.failures == 1 and s.deliveries == [] and s.fired == [] and pending == Set())
  run restartBeforeFailureCommitIsInterruptedTest = handoffAtTen.then(openHarness(Auto(10)))
    .then(send(Auto(10), false)).then(crash).then(settle(Auto(10)))
    .expect(s.skipped == ["interrupted"] and s.failures == 0 and s.deliveries == [])

  /** Two requests in one clock instant; replay before and after settlement is receipt-only. */
  run sameInstantManualFiringsSettleByIdTest = start(false).then(crash).then(runNow("a", false, "user"))
    .then(runNow("b", false, "user")).then(replay("a"))
    .then(deliveredId(Manual("b"))).expect(pending == Set(Manual("a")) and s.next == 10)
    .then(crash).then(replay("a")).then(settle(Manual("a"))).then(replay("b")).then(crash)
    .expect(s.deliveries == [Manual("b")] and s.outcomes == [Manual("b"), Manual("a")] and pending == Set())

  run threeFailedStartsPauseTest = handoffAtTen.then(failTurn(Auto(10))).then(settle(Auto(10)))
    .then(s' = { ...s, clock: 69 }).then(wake(false)).then(failTurn(Auto(69))).then(settle(Auto(69)))
    .then(s' = { ...s, clock: 130 }).then(wake(false)).then(failTurn(Auto(130))).then(crash).then(settle(Auto(130)))
    .expect(s.state == "paused" and s.failures == 3 and s.fired == [])
}
