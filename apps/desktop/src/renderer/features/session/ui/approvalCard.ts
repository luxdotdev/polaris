/**
 * Which card an Approval shows in the conversation (12-2). The kind picks the card; a payload is
 * read only on the kinds the Daemon sends it with (a grant on `grant`, the rest on tool calls).
 */
import type { ApprovalRequest, OriginApproval } from "@polaris/protocol";
import { Data } from "effect";
import { type DataSourceTarget, dataSourceTarget } from "../../data/approval/model.ts";
import type { DataWrite } from "../../data/write/model.ts";

export type ApprovalCardView = Data.TaggedEnum<{
  Secret: Record<never, never>;
  ComputerUse: Record<never, never>;
  Question: Record<never, never>;
  /** `app` and `headed-input`: the app the session asks to use. */
  App: Record<never, never>;
  Grant: Record<never, never>;
  DataWrite: { readonly write: DataWrite };
  DataSource: { readonly target: DataSourceTarget };
  Origin: { readonly origin: OriginApproval };
  /** A command, edit or tool: Approve, Always here, Deny. */
  Command: { readonly wants: string };
}>;

export const ApprovalCardView = Data.taggedEnum<ApprovalCardView>();

const KIND_WANTS = {
  grant: "wants session authority",
  command: "wants to run a command",
  "file-change": "wants to change files",
  tool: "wants to use a tool",
} as const;

const commandOf = (request: ApprovalRequest, kind: keyof typeof KIND_WANTS) =>
  ApprovalCardView.Command({
    wants:
      request.profileAttach === undefined ? KIND_WANTS[kind] : "wants to profile this Node process",
  });

/** A tool call's card: its write, then its Data Source, then its Origin, else the plain card. */
const payloadOf = (request: ApprovalRequest, kind: "command" | "file-change" | "tool") => {
  if (request.dataWrite !== undefined)
    return ApprovalCardView.DataWrite({ write: request.dataWrite });
  const target = dataSourceTarget(request);

  if (target !== null) return ApprovalCardView.DataSource({ target });

  if (request.origin !== undefined) return ApprovalCardView.Origin({ origin: request.origin });

  return commandOf(request, kind);
};

export const approvalCardOf = (request: ApprovalRequest): ApprovalCardView => {
  const { kind } = request;

  switch (kind) {
    case "secret":
      return ApprovalCardView.Secret();
    case "computer-use":
      return ApprovalCardView.ComputerUse();
    case "question":
      return ApprovalCardView.Question();
    case "app":
    case "headed-input":
      return ApprovalCardView.App();
    case "grant":
      return request.grant === undefined ? commandOf(request, kind) : ApprovalCardView.Grant();
    case "command":
    case "file-change":
    case "tool":
      return payloadOf(request, kind);
  }
};
