/**
 * The server requests Codex asks Polaris to answer, as the approvals Polaris shows:
 * what each says, and how a decision answers it.
 */
import {
  type ApprovalDecision,
  type ApprovalKind,
  ApprovalQuestion,
  CommandNote,
  QuestionOption,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import {
  type CommandFields,
  commandNotes,
  directory,
  harmless,
  notedDetail,
  only,
  quoted,
} from "../commandNotes.ts";
import {
  approvalDecision,
  elicitationDecision,
  permissionsDecision,
  userInputDecision,
} from "./mapping.ts";
import * as P from "./protocol.ts";

/** A server request Polaris shows as an approval, and how to answer it. */
export interface ApprovalPrompt {
  readonly kind: ApprovalKind;
  readonly title: string;
  readonly detail: string | null;
  readonly commandText?: string | undefined;
  /** For a tool or a command: its text is all of the request, so it may be answered from that alone. */
  readonly textWhole?: boolean | undefined;
  readonly options: ReadonlyArray<string>;
  readonly questions?: ReadonlyArray<ApprovalQuestion>;
  readonly respond: (decision: ApprovalDecision) => P.ServerRequestResponse;
}

const decode = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const decodeOption = Schema.decodeUnknownOption(schema);

  return (input: P.RpcPayload): S["Type"] | null => Option.getOrNull(decodeOption(input));
};

const decodeCommandApproval = decode(P.CommandApprovalParams);

const decodeFileApproval = decode(P.FileChangeApprovalParams);

const decodePermissions = decode(P.PermissionsApprovalParams);

const decodeUserInput = decode(P.UserInputParams);

const decodeElicitation = decode(P.ElicitationParams);

const decodeNetwork = Schema.decodeUnknownOption(
  Schema.Struct({ host: Schema.String, protocol: Schema.String })
);

const networkNote = (context: P.RpcPayload) =>
  Option.match(decodeNetwork(context), {
    onNone: () => CommandNote.notShown,
    onSome: ({ host, protocol }) => quoted(`${host} over ${protocol}`, CommandNote.reaches),
  });

/** More would push the command's own card out of view. */
const MAX_ACCESS_CHARACTERS = 500;

const accessNote = (permissions: P.RpcPayload) => {
  const shown = JSON.stringify(permissions);

  return shown.length > MAX_ACCESS_CHARACTERS
    ? CommandNote.notShown
    : quoted(shown, CommandNote.moreAccess);
};

/**
 * Every field of codex-cli 0.177.1's request, with `additionalPermissions` from its experimental
 * API. Allow never applies a proposed amendment, so those say nothing about what runs.
 */
const commandFields = (directories: ReadonlyArray<string>): CommandFields =>
  new Map([
    ["cwd", directory(directories)],
    ["networkApprovalContext", networkNote],
    ["additionalPermissions", accessNote],
    ["kind", only("command")],
    ["environmentId", only("local")],
    ...[
      "threadId",
      "turnId",
      "itemId",
      "startedAtMs",
      "approvalId",
      "reason",
      "command",
      "commandActions",
      "proposedExecpolicyAmendment",
      "proposedNetworkPolicyAmendments",
      "availableDecisions",
    ].map((key) => [key, harmless] as const),
  ]);

/** The approval shown for each server request Polaris answers; null when its params don't parse. */
export const approvalPrompts = new Map<
  string,
  (
    params: P.RpcPayload,
    /** The session's own directory, in each spelling Codex may report. */
    directories: ReadonlyArray<string>
  ) => {
    readonly threadId: string;
    readonly turnId: string | null;
    readonly prompt: ApprovalPrompt;
  } | null
>([
  [
    "item/commandExecution/requestApproval",
    (params, directories) => {
      const p = decodeCommandApproval(params);

      if (p === null) return null;
      const notes = commandNotes(params, commandFields(directories));

      return {
        threadId: p.threadId,
        turnId: p.turnId,
        prompt: {
          kind: "command",
          title: p.command ?? "Run a command",
          ...notedDetail(notes, p.reason ?? (notes.length === 0 ? (p.cwd ?? null) : null)),
          commandText: p.command ?? undefined,
          options: [],
          respond: approvalDecision,
        },
      };
    },
  ],
  [
    "item/fileChange/requestApproval",
    (params) => {
      const p = decodeFileApproval(params);

      return p === null
        ? null
        : {
            threadId: p.threadId,
            turnId: p.turnId,
            prompt: {
              kind: "file-change",
              title: p.grantRoot ? `Allow writes under ${p.grantRoot}` : "Apply file changes",
              detail: p.reason ?? null,
              options: [],
              respond: approvalDecision,
            },
          };
    },
  ],
  [
    "item/permissions/requestApproval",
    (params) => {
      const p = decodePermissions(params);

      return p === null
        ? null
        : {
            threadId: p.threadId,
            turnId: p.turnId,
            prompt: {
              kind: "tool",
              title: "Grant additional permissions",
              detail: [p.reason, JSON.stringify(p.permissions)].filter(Boolean).join("\n"),
              textWhole: true,
              options: [],
              respond: (decision) => permissionsDecision(p.permissions, decision),
            },
          };
    },
  ],
  [
    "item/tool/requestUserInput",
    (params) => {
      const p = decodeUserInput(params);

      return p === null
        ? null
        : {
            threadId: p.threadId,
            turnId: p.turnId,
            prompt: {
              kind: "question",
              title: p.questions.map((q) => q.question).join("\n"),
              detail: p.questions.map((q) => q.header).join(" · ") || null,
              options: p.questions[0]?.options?.map((o) => o.label) ?? [],
              questions: p.questions.map(
                (q) =>
                  new ApprovalQuestion({
                    header: q.header,
                    question: q.question,
                    options: (q.options ?? []).map((o) => new QuestionOption(o)),
                    multiSelect: false,
                  })
              ),
              respond: (decision) => userInputDecision(p.questions, decision),
            },
          };
    },
  ],
  [
    "mcpServer/elicitation/request",
    (params) => {
      const p = decodeElicitation(params);

      return p === null
        ? null
        : {
            threadId: p.threadId,
            turnId: p.turnId,
            prompt: {
              kind: "tool",
              title: `${p.serverName}: ${p.message}`,
              detail: null,
              options: [],
              respond: elicitationDecision,
            },
          };
    },
  ],
]);
