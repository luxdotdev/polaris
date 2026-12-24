/** Which answers a Client may offer an approval, matching what the Daemon accepts (ENG-1793). */
import { appDecisionRefusal } from "./computerUsePolicy.ts";
import { ApprovalDecision, type ApprovalRequest } from "./domain.ts";
import type { Actor } from "./extensions.ts";

/** The parts of a request that decide whether "always" can answer it. */
export type AlwaysFacts = Pick<
  ApprovalRequest,
  "kind" | "grant" | "profileAttach" | "dataSource" | "dataWrite" | "origin"
>;

const REMEMBER = ApprovalDecision.cases.Allow.make({ remember: true });

/**
 * Whether a plain "always", an `Allow` with `remember` and no scope, may be offered. False where
 * the Daemon refuses it, for what runs once (a Data write, an attach), and for a Data Source or
 * Origin Approval, whose own card shows the scope that is remembered.
 */
export const plainAlwaysAllowed = (request: AlwaysFacts, actor: Actor | null = null): boolean =>
  request.kind !== "question" &&
  request.kind !== "secret" &&
  request.kind !== "computer-use" &&
  (request.kind !== "grant" || request.grant?.rememberable === true) &&
  request.profileAttach === undefined &&
  request.dataSource === undefined &&
  request.dataWrite === undefined &&
  request.origin === undefined &&
  appDecisionRefusal(request.kind, REMEMBER, actor) === null;
