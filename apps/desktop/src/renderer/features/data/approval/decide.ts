/**
 * How every place answers a Data Source Approval the same way: the scope its card shows, the
 * decision Approve sends from any path, and what this device already decided, so each view agrees.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import {
  type ApprovalDecision,
  type ApprovalRequest,
  type DataSource,
  type OriginScope,
  plainAlwaysAllowed,
  type SessionId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { Decisions } from "../../../commands.ts";
import { neededScope, originTarget } from "../../requests/approval/model.ts";
import { type DataScope, type DataSourceTarget, dataSourceTarget } from "./model.ts";
import { type Answer, approvalAnswers } from "./answer.ts";

/**
 * An Approve the Host took, for the other requests pending when it was sent. A request raised
 * later proves the Host holds no rule for it (it's revoked, or another Daemon).
 */
export interface Grant {
  readonly hostKey: string;
  readonly target: DataSourceTarget;
  readonly scope: DataScope;
  readonly covering: ReadonlySet<string>;
}

interface State {
  /** The scope each request's card shows; "target" until the user picks. */
  readonly scopes: Readonly<Record<string, DataScope>>;
  /** The scope each Origin Approval's card shows; what its Send needs until the user picks. */
  readonly originScopes: Readonly<Record<string, OriginScope>>;
  /** Requests this device answered, until the Daemon resolves them. */
  readonly decided: Readonly<Record<string, Answer>>;
  /** Targets approved here, for the other requests pending when the Host took the Approve. */
  readonly grants: ReadonlyArray<Grant>;
}

export const decisionStore = createStore<State>(() => ({
  scopes: {},
  originScopes: {},
  decided: {},
  grants: [],
}));

export const approvalScope = (key: string): DataScope =>
  decisionStore.getState().scopes[key] ?? "target";

export const useApprovalScope = (key: string): DataScope =>
  useStore(decisionStore, (s) => s.scopes[key] ?? "target");

export const setApprovalScope = (key: string, scope: DataScope) =>
  decisionStore.setState((s) => ({ ...s, scopes: { ...s.scopes, [key]: scope } }));

export const useDecidedHere = (key: string) =>
  useStore(decisionStore, (s) => s.decided[key] ?? null);

/** An Origin Approval's scope as its card shows it: the user's pick, else what its Send needs. */
export const useOriginApprovalScope = (key: string, needed: OriginScope): OriginScope =>
  useStore(decisionStore, (s) => s.originScopes[key] ?? needed);

export const setOriginApprovalScope = (key: string, scope: OriginScope) =>
  decisionStore.setState((s) => ({
    ...s,
    originScopes: { ...s.originScopes, [key]: scope },
  }));

/** What each Host had pending at the settler's last pass, by `hostApprovalKey`. */
let seenPending: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** What was pending when each Data Source Approve was sent: its grant covers only those. */
const pendingAtSend = new Map<string, ReadonlyMap<string, ReadonlySet<string>>>();

/** The settler's pass: what each Host has pending now. */
export const notePending = (pending: ReadonlyMap<string, ReadonlySet<string>>) => {
  seenPending = pending;
};

/** A request whose card remembers its decision and shows it in every view. */
const hasCard = (request: ApprovalRequest) =>
  dataSourceTarget(request) !== null || originTarget(request) !== null;

/** Allows this request only. An origin's names what its Send needs: older Daemons deny a write without it. */
export const allowOnce = (request: ApprovalRequest): ApprovalDecision => {
  const origin = originTarget(request);

  return origin === null
    ? Decisions.Allow({ remember: false })
    : Decisions.Allow({ remember: false, originScope: neededScope(origin) });
};

/**
 * Approve from a place that doesn't show the request's scope (a notification, the inbox, a hover
 * card, the shortcut): once, whatever scope its card holds, unless "always" was asked and has no
 * scope to show (V-382). Only the card remembers a Data Source or an origin.
 */
export const allowFor = (request: ApprovalRequest, remember: boolean): ApprovalDecision =>
  remember && plainAlwaysAllowed(request)
    ? Decisions.Allow({ remember: true })
    : allowOnce(request);

/** What such a place calls it: "Allow once" where the request's own card would remember more. */
export const approveLabel = (request: ApprovalRequest) =>
  hasCard(request) ? "Allow once" : "Approve";

/**
 * Whether an Allow may outlive its request. Never on a Host shared with you: a Teammate allows
 * one request, and what is always allowed there is the owner's (`session.approvals.ts`).
 */
export const offersRemember = (request: ApprovalRequest, theirs: boolean) =>
  !theirs && request.profileAttach === undefined;

/**
 * "Always allow" is offered only where the Daemon takes it with no scope: never for a Data Source
 * or Origin Approval (its card chooses), a write, a profile, headed input or a Grant asked each
 * time; nor to a Teammate.
 */
export const offersAlwaysAllow = (request: ApprovalRequest, theirs: boolean) =>
  offersRemember(request, theirs) && plainAlwaysAllowed(request);

/** The same server, database, user and provider branch, as the Daemon keys an approval (V-390). */
export const sameTarget = (
  a: DataSourceTarget,
  b: Omit<DataSourceTarget, "sourceId" | "sourceName">
) =>
  a.engine === b.engine &&
  a.host === b.host &&
  a.port === b.port &&
  a.database === b.database &&
  (a.user ?? "") === (b.user ?? "") &&
  a.branch?.provider === b.branch?.provider &&
  a.branch?.name === b.branch?.name;

/** Whether approving `granted` at `scope` lets agents read `asked`; a server grant is per user. */
export const covers = (granted: DataSourceTarget, scope: DataScope, asked: DataSourceTarget) =>
  scope === "server"
    ? granted.engine === asked.engine &&
      granted.host === asked.host &&
      granted.port === asked.port &&
      (granted.user ?? "") === (asked.user ?? "")
    : sameTarget(granted, asked);

/** The listed Data Source that points at the request's target, whatever it's called now. */
export const sourceForTarget = (
  sources: ReadonlyArray<DataSource>,
  target: DataSourceTarget
): DataSource | undefined => sources.find((s) => sameTarget(target, s));

/** One answer at a time, from every path: a Data Source Approval's and a Data write's (V-389). */
const answeredOnce = (request: ApprovalRequest) =>
  dataSourceTarget(request) !== null || request.dataWrite !== undefined;

/** An answer sent for the user follows an approval already there, so it isn't `once`. */
const answerOf = (request: ApprovalRequest, decision: ApprovalDecision, auto: boolean): Answer => {
  if (!Predicate.isTagged(decision, "Allow")) return "denied";

  return decision.remember || auto || !hasCard(request) ? "approved" : "once";
};

/**
 * Records a decision being sent, so every view of the request shows it at once. False for a Data
 * Source Approval or write whose answer is in flight, taken, or refused when sent for the user.
 */
export const noteDecision = (
  key: string,
  request: ApprovalRequest,
  decision: ApprovalDecision,
  auto = false
) => {
  const answer = answerOf(request, decision, auto);

  if (answeredOnce(request) && !approvalAnswers.send(key, { type: "send", answer, auto }))
    return false;

  if (!hasCard(request)) return true;

  if (answer === "approved" && !auto && dataSourceTarget(request) !== null)
    pendingAtSend.set(key, seenPending);
  decisionStore.setState((s) => ({ ...s, decided: { ...s.decided, [key]: answer } }));

  return true;
};

/** After the Host accepted an answer: a remembered Approve's pending requests it covers are answered. */
export const noteGrant = (
  hostKey: string,
  request: ApprovalRequest,
  decision: ApprovalDecision
) => {
  const target = dataSourceTarget(request);
  const key = hostApprovalKey(hostKey, request);

  if (answeredOnce(request)) approvalAnswers.send(key, { type: "accept" });

  if (target === null) return;
  const atSend = pendingAtSend.get(key)?.get(hostKey) ?? new Set<string>();

  pendingAtSend.delete(key);

  if (!Predicate.isTagged(decision, "Allow") || !decision.remember) return;
  const covering = new Set([...atSend].filter((k) => k !== key));
  const grant: Grant = { hostKey, target, scope: decision.dataScope ?? "target", covering };

  decisionStore.setState((s) => ({ ...s, grants: [...s.grants, grant] }));
};

/** A refused answer: the request is open again in every view, saying it didn't go through. */
export const forgetDecision = (key: string) => {
  pendingAtSend.delete(key);
  approvalAnswers.send(key, { type: "refuse" });
  decisionStore.setState((s) => {
    const { [key]: _gone, ...decided } = s.decided;

    return { ...s, decided };
  });
};

/** Requests no longer pending: their answers go with them, once none is in flight. */
export const forgetAnswersExcept = (pending: ReadonlySet<string>) =>
  approvalAnswers.forgetWhere(
    (key) => !pending.has(key) && approvalAnswers.get(key).value !== "sending"
  );

/** A test's teardown: every answer, scope, decision and grant this device holds. */
export const clearDecisions = () => {
  seenPending = new Map();
  pendingAtSend.clear();
  approvalAnswers.clear();
  decisionStore.setState({ scopes: {}, originScopes: {}, decided: {}, grants: [] });
};

export interface PendingOn {
  readonly sessionId: SessionId;
  readonly request: ApprovalRequest;
}

/**
 * The grants against what each Host has pending now (keys from `hostApprovalKey`): a grant goes
 * once nothing it covers is, or its Host is gone. What it covers never grows.
 */
export const reconcileGrants = (
  grants: ReadonlyArray<Grant>,
  pending: ReadonlyMap<string, ReadonlySet<string>>
): ReadonlyArray<Grant> =>
  grants.flatMap((g) => {
    const now = pending.get(g.hostKey);

    if (now === undefined) return [];

    return [...g.covering].some((key) => now.has(key)) ? [g] : [];
  });

/** Brings the store's grants in line with what the Hosts have pending; unchanged ones stay. */
export const pruneGrants = (pending: ReadonlyMap<string, ReadonlySet<string>>) =>
  decisionStore.setState((s) => {
    const next = reconcileGrants(s.grants, pending);
    const same = next.length === s.grants.length && next.every((g, i) => g === s.grants[i]);

    return same ? s : { ...s, grants: next };
  });

/**
 * Requests a grant here covers, pending since before the Host took it, whose own answer hasn't
 * started: they're answered too. The answer machine is the one record of what was sent.
 */
export const coveredPending = (
  hostKey: string,
  pending: ReadonlyArray<PendingOn>,
  grants: State["grants"]
): ReadonlyArray<PendingOn> =>
  pending.filter(({ request }) => {
    const target = dataSourceTarget(request);
    const key = hostApprovalKey(hostKey, request);

    return (
      target !== null &&
      approvalAnswers.get(key).value === "open" &&
      grants.some(
        (g) => g.hostKey === hostKey && g.covering.has(key) && covers(g.target, g.scope, target)
      )
    );
  });
