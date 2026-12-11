/**
 * How every place answers a Data Source Approval the same way: the scope its card shows, the
 * decision Approve sends from any path, and what this device already decided, so each view agrees.
 */
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import type {
  ApprovalDecision,
  ApprovalRequest,
  DataSource,
  OriginScope,
  SessionId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { Decisions } from "../../../commands.ts";
import { approveOrigin, neededScope, originTarget } from "../../requests/approval/model.ts";
import {
  approveDecision,
  type DataScope,
  type DataSourceTarget,
  dataSourceTarget,
} from "./model.ts";
import { type Answer, approvalAnswers } from "./answer.ts";

interface Grant {
  readonly hostKey: string;
  readonly target: DataSourceTarget;
  readonly scope: DataScope;
}

interface State {
  /** The scope each request's card shows; "target" until the user picks. */
  readonly scopes: Readonly<Record<string, DataScope>>;
  /** The scope each Origin Approval's card shows; what its Send needs until the user picks. */
  readonly originScopes: Readonly<Record<string, OriginScope>>;
  /** Requests this device answered, until the Daemon resolves them. */
  readonly decided: Readonly<Record<string, "approved" | "denied">>;
  /** Targets approved here, for other sessions still asking for them. */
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

/** An Origin Approval's scope: the user's pick, else what the waiting Send needs. */
export const originApprovalScope = (key: string, request: ApprovalRequest): OriginScope => {
  const target = originTarget(request);

  return (
    decisionStore.getState().originScopes[key] ?? (target === null ? "reads" : neededScope(target))
  );
};

export const useOriginApprovalScope = (key: string, needed: OriginScope): OriginScope =>
  useStore(decisionStore, (s) => s.originScopes[key] ?? needed);

export const setOriginApprovalScope = (key: string, scope: OriginScope) =>
  decisionStore.setState((s) => ({
    ...s,
    originScopes: { ...s.originScopes, [key]: scope },
  }));

/** A request whose card remembers its decision and shows it in every view. */
const hasCard = (request: ApprovalRequest) =>
  dataSourceTarget(request) !== null || originTarget(request) !== null;

/**
 * Approve from any path: a Data Source Approval's is the card's, remembered; writes and profiles run once;
 * others as asked.
 */
export const allowFor = (
  key: string,
  request: ApprovalRequest,
  remember: boolean
): ApprovalDecision => {
  if (request.dataWrite !== undefined || request.profileAttach !== undefined)
    return Decisions.Allow({ remember: false });

  if (originTarget(request) !== null) return approveOrigin(originApprovalScope(key, request));

  return dataSourceTarget(request) === null
    ? Decisions.Allow({ remember })
    : approveDecision(approvalScope(key));
};

/**
 * Whether an Allow may outlive its request. Never on a Host shared with you: a Teammate allows
 * one request, and what is always allowed there is the owner's (`session.approvals.ts`).
 */
export const offersRemember = (request: ApprovalRequest, theirs: boolean) =>
  !theirs && request.profileAttach === undefined;

/**
 * No path offers "Always allow" for a Data Source or Origin Approval (its card chooses), write
 * or profile, nor for headed input, which the Daemon never always-allows; nor to a Teammate.
 */
export const offersAlwaysAllow = (request: ApprovalRequest, theirs: boolean) =>
  offersRemember(request, theirs) &&
  !hasCard(request) &&
  request.dataWrite === undefined &&
  request.kind !== "headed-input";

/** The same server, database and user, as the Daemon keys an approval. */
export const sameTarget = (
  a: DataSourceTarget,
  b: Omit<DataSourceTarget, "sourceId" | "sourceName">
) =>
  a.engine === b.engine &&
  a.host === b.host &&
  a.port === b.port &&
  a.database === b.database &&
  (a.user ?? "") === (b.user ?? "");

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

/**
 * Records a decision being sent, so every view of the request shows it at once. False for a Data
 * Source Approval whose answer is in flight, taken, or refused when sent for the user: send nothing.
 */
export const noteDecision = (
  key: string,
  request: ApprovalRequest,
  decision: ApprovalDecision,
  auto = false
) => {
  if (!hasCard(request)) return true;
  const answer: Answer = Predicate.isTagged(decision, "Allow") ? "approved" : "denied";

  if (
    dataSourceTarget(request) !== null &&
    !approvalAnswers.send(key, { type: "send", answer, auto })
  )
    return false;

  decisionStore.setState((s) => ({ ...s, decided: { ...s.decided, [key]: answer } }));

  return true;
};

/** After the Host accepted an answer: an Approve's other requests it covers are answered too. */
export const noteGrant = (
  hostKey: string,
  request: ApprovalRequest,
  decision: ApprovalDecision
) => {
  const target = dataSourceTarget(request);

  if (target === null) return;
  approvalAnswers.send(hostApprovalKey(hostKey, request), { type: "accept" });

  if (!Predicate.isTagged(decision, "Allow")) return;
  const grant = { hostKey, target, scope: decision.dataScope ?? "target" };

  decisionStore.setState((s) => ({ ...s, grants: [...s.grants, grant] }));
};

/** A refused answer: the request is open again in every view, saying it didn't go through. */
export const forgetDecision = (key: string) => {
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

/** A test's teardown. */
export const clearApprovalAnswers = () => approvalAnswers.clear();

/** A test's teardown: every answer, scope, decision and grant this device holds. */
export const clearDecisions = () => {
  approvalAnswers.clear();
  decisionStore.setState({ scopes: {}, originScopes: {}, decided: {}, grants: [] });
};

export interface PendingOn {
  readonly sessionId: SessionId;
  readonly request: ApprovalRequest;
}

/** Requests on the Host still asking for a target this device approved: they're answered too. */
export const coveredPending = (
  hostKey: string,
  pending: ReadonlyArray<PendingOn>,
  state: Pick<State, "decided" | "grants">
): ReadonlyArray<PendingOn> =>
  pending.filter(({ request }) => {
    const target = dataSourceTarget(request);

    return (
      target !== null &&
      state.decided[hostApprovalKey(hostKey, request)] === undefined &&
      state.grants.some((g) => g.hostKey === hostKey && covers(g.target, g.scope, target))
    );
  });
