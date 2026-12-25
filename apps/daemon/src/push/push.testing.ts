/** Host stream items for push tests: one Claude Code session, its Turns, approvals and notifications. */
import {
  AgentSession,
  ApprovalRequest,
  BackgroundTask,
  ConstellationId,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  RequestId,
  Sequence,
  SessionId,
  SessionNotification,
  SessionSummary,
  Turn,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import {
  fromBase64Url,
  HostSlice,
  LIVE_HPKE_INFO,
  PUSH_ENC_BYTES,
  type PushMessage,
  type PushRegistration,
  type WakeOutcome,
} from "@polaris/protocol/relay";
import { Effect, Option, Schema, Stream, Struct } from "effect";
import { RelayRoute } from "../linkedDevices/route.ts";
import type { PushTarget } from "../linkedDevices/store.ts";
import { patchSession } from "../store/model.ts";
import { stillWaiting } from "../../../../tooling/test/stillWaiting.ts";

const at = "2026-10-27T12:00:00.000Z";

/** Polls until `probe` finds something; a stuck wait names `what` on stderr. */
export const waitUntil = <A>(probe: () => A | undefined, what: string) =>
  Effect.gen(function* () {
    const arrived = stillWaiting(() => what);
    let found = probe();

    while (found === undefined) {
      yield* Effect.sleep("25 millis");
      found = probe();
    }

    arrived();

    return found;
  });

export const SESSION_ID = SessionId.make("s1");

export const session = new AgentSession({
  id: SESSION_ID,
  workspaceId: WorkspaceId.make("w1"),
  harness: "claude",
  title: "Fix the flaky test",
  cwd: "/repo",
  worktreeId: null,
  state: "working",
  permissionMode: "supervised",
  model: null,
  effort: null,
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 1,
  contextUsage: null,
  lastError: null,
  createdAt: at,
  updatedAt: at,
});

/** The session as a Constellation worker's, as the Host stream's Snapshot marks it. */
export const workerSession = patchSession(session, {
  worker: { constellationId: ConstellationId.make("c1") },
});

export const snapshot = (listed: AgentSession = session): HostStreamItem =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(1),
    workspaces: [],
    worktrees: [],
    sessions: [
      new SessionSummary({
        session: listed,
        pendingApprovals: [],
        lastTurnPreview: null,
        subagents: [],
      }),
    ],
  });

export const synchronized = (): HostStreamItem =>
  HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(1) });

let sequence = 1;

export const event = (domain: DomainEvent, approvalSessionId?: SessionId): HostStreamItem => {
  const envelope = new EventEnvelope({
    sequence: Sequence.make(++sequence),
    occurredAt: at,
    commandId: null,
    event: domain,
  });

  return HostStreamItem.cases.Event.make(
    approvalSessionId === undefined ? { envelope } : { envelope, approvalSessionId }
  );
};

export const turn = (
  id: string,
  replyPreview: string | null = null,
  status: Turn["status"] = replyPreview === null ? "working" : "completed",
  trigger: Turn["trigger"] = null
) =>
  new Turn({
    id: TurnId.make(id),
    sessionId: SESSION_ID,
    index: 0,
    prompt: "go",
    replyPreview,
    trigger,
    attachments: [],
    model: null,
    effort: null,
    status,
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: at,
    endedAt: null,
  });

export const approval = (
  id: string,
  kind: ApprovalRequest["kind"] = "command",
  title = "Run bun test",
  sessionId = SESSION_ID,
  detail: string | null = "bun test apps/daemon",
  commandText?: string
) =>
  new ApprovalRequest({
    id: RequestId.make(id),
    sessionId,
    turnId: TurnId.make("t1"),
    kind,
    title,
    detail,
    commandText,
    textExact: true,
    options: [],
    questions: [],
    openedAt: at,
  });

export const turnStarted = (id: string) =>
  event(DomainEvent.cases.TurnStarted.make({ turn: turn(id), actor: null }));

export const turnEnded = (id: string, reply: string) =>
  event(DomainEvent.cases.TurnEnded.make({ turn: turn(id, reply) }));

/** Turn `id` ended failed, with `reply` or none. */
export const turnFailed = (id: string, reply: string | null) =>
  event(
    DomainEvent.cases.TurnEnded.make({
      turn: turn(id, reply, "failed"),
    })
  );

export const commandApproval = (id: string) =>
  approval(
    id,
    "command",
    "Run bun test",
    SESSION_ID,
    "bun test apps/daemon",
    "bun test apps/daemon"
  );

export const approvalRequested = (id: string, kind: ApprovalRequest["kind"] = "command") =>
  event(
    DomainEvent.cases.ApprovalRequested.make({
      request: kind === "command" ? commandApproval(id) : approval(id, kind),
    })
  );

/** A Lead's question recorded again once it is the user's (ADR 0124). */
export const questionHandedToUser = (id: string) =>
  event(
    DomainEvent.cases.ApprovalRequested.make({
      request: new ApprovalRequest(
        Struct.assign(approval(id, "question"), { forUser: true as const })
      ),
    })
  );

export const CHILD_ID = SessionId.make("s-child");

export const childApproval = (id: string) =>
  approval(id, "command", "cd /repo && bun test", CHILD_ID, null, "cd /repo && bun test");

export const childApprovalRequested = (id: string) =>
  event(DomainEvent.cases.ApprovalRequested.make({ request: childApproval(id) }), SESSION_ID);

export const childQuestion = (id: string) => approval(id, "question", "Which branch?", CHILD_ID);

export const childQuestionRequested = (id: string) =>
  event(DomainEvent.cases.ApprovalRequested.make({ request: childQuestion(id) }), SESSION_ID);

export const backgroundTasks = (count: number) =>
  event(
    DomainEvent.cases.SessionBackgroundTasksChanged.make({
      sessionId: SESSION_ID,
      tasks: Array.from(
        { length: count },
        (_, i) => new BackgroundTask({ id: `task${i}`, kind: "command", description: "watch" })
      ),
    })
  );

export const notified = (id: string, automatic: boolean) =>
  event(
    DomainEvent.cases.SessionNotified.make({
      sessionId: SESSION_ID,
      notification: new SessionNotification({
        id,
        title: automatic ? "A asks you" : "Done",
        body: automatic ? "Which base should I use?" : "All green",
        at,
        automatic,
        constellationId: automatic ? "c1" : null,
      }),
    })
  );

export const sessionCreated = (created: AgentSession) =>
  event(DomainEvent.cases.SessionCreated.make({ session: created, actor: null }));

/** Opens a slice `sealSlice` sealed to the key pair whose private half is `recipientKey`. */
export const openSlice = async (recipientKey: CryptoKey, sealed: string): Promise<HostSlice> => {
  const { pushSuite } = await import("./seal.ts");
  const bytes = Option.getOrThrow(fromBase64Url(sealed));

  const recipient = await pushSuite.createRecipientContext({
    recipientKey,
    enc: new Uint8Array(bytes.subarray(0, PUSH_ENC_BYTES)),
    info: new TextEncoder().encode(LIVE_HPKE_INFO),
  });

  const plain = new TextDecoder().decode(
    await recipient.open(new Uint8Array(bytes.subarray(PUSH_ENC_BYTES)))
  );

  return Schema.decodeUnknownSync(Schema.fromJsonString(HostSlice))(plain);
};

export const unused = Effect.die("not used by the notifier");

/** A Relay route with one device registered for push, whose wakes answer what `wake` says. */
export const pushRoute = (options: {
  readonly wake: (message: PushMessage) => WakeOutcome;
  readonly registration?: Partial<PushRegistration> | undefined;
  readonly watchLive?: RelayRoute["Service"]["watchLive"];
}) =>
  RelayRoute.of({
    status: unused,
    linkInfo: unused,
    enable: () => unused,
    setUrl: () => unused,
    disable: unused,
    startLink: unused,
    awaitLink: () => unused,
    cancelLink: () => unused,
    add: () => unused,
    list: unused,
    watch: Stream.empty,
    unlink: () => unused,
    unlinkSelf: () => unused,
    registerPush: () => unused,
    unregisterPush: () => unused,
    pushTargets: () => [
      // SAFETY: the notifier reads only the device's id and the switches set here.
      { device: { id: "phone" }, registration: options.registration ?? {} } as PushTarget,
    ],
    watchPush: () => () => {},
    registerLiveActivity: () => unused,
    unregisterLiveActivity: () => unused,
    liveTargets: () => [],
    watchLive: options.watchLive ?? (() => () => {}),
    sendLive: () => false,
    host: { hostId: "host-1", hostName: "studio" },
    wake: (_, message) => Effect.sync(() => options.wake(message)),
    checkPush: () => unused,
    wakePeer: () => unused,
  });
