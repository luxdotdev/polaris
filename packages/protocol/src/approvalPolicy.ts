/** Which answers a Client may offer an approval, matching what the Daemon accepts (ENG-1793). */
import { appDecisionRefusal } from "./computerUsePolicy.ts";
import {
  ApprovalDecision,
  type ApprovalRequest,
  type OriginApproval,
  type OriginScope,
} from "./domain.ts";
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

/** What a waiting Send needs of its origin: a write is denied by `reads`, and a read asks no more. */
export const neededScope = (origin: Pick<OriginApproval, "write">): OriginScope =>
  origin.write ? "reads-and-writes" : "reads";

/**
 * Allows this request only. An Origin Approval's names what its Send needs: Daemons from before
 * ENG-1628 read an absent scope as `reads`, and deny the write the user just allowed.
 */
export const allowOnce = (request: Pick<ApprovalRequest, "origin">): ApprovalDecision =>
  request.origin === undefined
    ? ApprovalDecision.cases.Allow.make({ remember: false })
    : ApprovalDecision.cases.Allow.make({
        remember: false,
        originScope: neededScope(request.origin),
      });

/** What a button that allows once is called: "Allow once" where the request's own card would remember more. */
export const approveLabel = (request: Pick<ApprovalRequest, "dataSource" | "origin">) =>
  request.dataSource === undefined && request.origin === undefined ? "Approve" : "Allow once";

/** What an approval asks to run or change, as its card shows it: a command's exact text first. */
export const askedText = (
  request: Pick<ApprovalRequest, "title" | "detail" | "commandText">
): string => request.commandText ?? request.detail ?? request.title;

/** Whether an older Daemon scrubbed this write's SQL without saying what it hid (V-556). */
const mayHide = ({ statement }: NonNullable<ApprovalRequest["dataWrite"]>) =>
  statement === undefined;

const hidesValues = ({ statement }: NonNullable<ApprovalRequest["dataWrite"]>) =>
  statement !== undefined && statement.hidden.length + statement.hiddenParams.length > 0;

/**
 * What an approval's card doesn't show of what runs, in words; null when it shows all of it. Where
 * this isn't null, only the request's own card offers Approve (V-547).
 */
export const hiddenNote = (
  request: Pick<
    ApprovalRequest,
    "kind" | "commandText" | "textExact" | "dataWrite" | "dataSource" | "origin" | "profileAttach"
  >
): string | null => {
  const { kind, commandText, textExact, dataWrite } = request;
  const { dataSource, origin, profileAttach } = request;

  if (dataWrite !== undefined) {
    if (mayHide(dataWrite))
      return "Part of this statement may be hidden. Update Polaris on its host.";

    return hidesValues(dataWrite)
      ? "Part of this statement is hidden because it may hold a credential."
      : null;
  }

  if (textExact === false)
    return kind === "command"
      ? "Part of this command is hidden because it holds a secret."
      : "Part of this request is hidden because it holds a secret.";

  // Polaris words these itself; any other tool or grant says when its text is all of it.
  const byPolaris = (dataSource ?? origin ?? profileAttach) !== undefined;

  if (kind === "grant" || (kind === "tool" && !byPolaris))
    return textExact === true ? null : "Some of this request isn't shown.";

  // An older Daemon says neither, so a missing command there isn't known to be missing.
  return kind === "command" && commandText === undefined && textExact !== undefined
    ? "The agent didn't say exactly what it runs."
    : null;
};
