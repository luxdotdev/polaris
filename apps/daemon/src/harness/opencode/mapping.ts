/**
 * Pure translations between Polaris and OpenCode 2's `/api`: permission rulesets, Model
 * ids, tool calls → `TurnItem`s, approvals, forms and prompts (with their `@path` mentions).
 */
import {
  ApprovalDecision,
  type ApprovalKind,
  ApprovalQuestion,
  CommandNote,
  type Attachment,
  Model,
  type ModelId,
  type PermissionMode,
  QuestionOption,
  type ToolKind,
  TurnItem,
} from "@polaris/protocol";
import { Match } from "effect";
import { basename, resolve, sep } from "node:path";
import { browserIdentity } from "../../cli/mcpGateway/browserIdentity.ts";
import {
  type CommandFields,
  commandNotes,
  directory,
  flag,
  harmless,
  notedDetail,
} from "../commandNotes.ts";
import { directoryFields, directoryFrom } from "../commandDirectory.ts";
import * as P from "./protocol.ts";

type Rule = P.PermissionRuleset[number];

export const rule = (action: string, effect: Rule["effect"]): Rule => ({
  action,
  resource: "*",
  effect,
});

/** Tools that only read, or talk to the user: never asked about. */
const READ_ONLY = ["read", "glob", "grep", "question"];

/**
 * The session ruleset for a mode. OpenCode applies the last matching rule, on top of the
 * agent's own, so each ruleset starts with a `*` rule that overrides every earlier one.
 */
export const rulesetFor = (mode: PermissionMode): P.PermissionRuleset =>
  Match.value(mode).pipe(
    Match.whenOr("plan", "supervised", () => [
      rule("*", "ask"),
      ...READ_ONLY.map((name) => rule(name, "allow")),
    ]),
    Match.when("auto-edits", () => [
      rule("*", "ask"),
      ...READ_ONLY.map((name) => rule(name, "allow")),
      rule("edit", "allow"),
    ]),
    // OpenCode has no approval reviewer: work freely inside the Workspace, ask to leave it.
    Match.when("auto", () => [rule("*", "allow"), rule("external_directory", "ask")]),
    Match.when("full-access", () => [rule("*", "allow")]),
    Match.exhaustive
  );

/** OpenCode's agent that builds: what a session runs on outside plan mode. */
export const BUILD_AGENT = "build";

/** The OpenCode agent a session runs on: its built-in `plan` agent in plan mode. */
export const agentFor = (mode: PermissionMode): string => (mode === "plan" ? "plan" : BUILD_AGENT);

/** `provider/model` → OpenCode's pair. The model part may itself contain `/` (OpenRouter). */
export const parseModelId = (id: ModelId): { providerID: string; modelID: string } | null => {
  const slash = id.indexOf("/");

  return slash <= 0 || slash === id.length - 1
    ? null
    : { providerID: id.slice(0, slash), modelID: id.slice(slash + 1) };
};

/** `provider/model` with its effort as OpenCode's Model ref. */
export const modelRef = (
  model: { readonly providerID: string; readonly modelID: string },
  variant: string | null
): P.SwitchModelBody["model"] =>
  variant === null
    ? { providerID: model.providerID, id: model.modelID }
    : { providerID: model.providerID, id: model.modelID, variant };

/**
 * The Models OpenCode can use on this Host, as `provider/model`. A Model's effort levels
 * are its `variants`; the default is the one OpenCode picks for a session without a Model.
 */
export const toModels = (
  models: ReadonlyArray<P.ModelInfo>,
  providers: ReadonlyArray<{ readonly id: string; readonly name?: string | undefined }>,
  defaultModel: P.ModelInfo | null
): ReadonlyArray<Model> => {
  const names = new Map(providers.map((p) => [p.id, p.name ?? p.id]));
  const defaultId = defaultModel === null ? null : `${defaultModel.providerID}/${defaultModel.id}`;

  return models.flatMap((model) => {
    if (model.status === "deprecated" || model.enabled === false) return [];
    const id = `${model.providerID}/${model.id}`;

    return [
      new Model({
        id,
        name: `${model.name ?? model.id} (${names.get(model.providerID) ?? model.providerID})`,
        description: null,
        efforts: (model.variants ?? []).map((variant) => variant.id),
        defaultEffort: null,
        isDefault: id === defaultId,
      }),
    ];
  });
};

/** What a path in the session's directory is, for a mention; null when there's nothing there. */
export type PathKind = (path: string) => "file" | "folder" | null;

/** A composer mention: `@path` or `@"path with spaces"` at a token start. */
const MENTION = /(?<=^|\s)@(?:"([^"]+)"|(\S+))/g;

type PromptFile = NonNullable<P.PromptBody["files"]>[number];

/**
 * A file per `@path` mention naming something in `cwd`, as OpenCode's own TUI attaches
 * one: `mention` points back at its span in the text.
 */
export const mentionFiles = (prompt: string, cwd: string, kindOf: PathKind): Array<PromptFile> =>
  [...prompt.matchAll(MENTION)].flatMap((match) => {
    const path = (match[1] ?? match[2] ?? "").replace(/\/$/, "");
    const absolute = resolve(cwd, path);
    const inside = absolute === cwd || absolute.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep);

    if (path === "" || !inside || kindOf(absolute) === null) return [];

    return [
      {
        uri: Bun.pathToFileURL(absolute).href,
        name: basename(absolute),
        mention: { start: match.index, end: match.index + match[0].length, text: match[0] },
      },
    ];
  });

/** A Turn's prompt: its text, a file per image attachment and a file per mention. */
export const promptInput = (
  prompt: string,
  attachments: ReadonlyArray<Attachment>,
  mentions: { readonly cwd: string; readonly kindOf: PathKind } | null = null
): Pick<P.PromptBody, "text" | "files"> => {
  const images = attachments.filter((a) => a.mimeType.startsWith("image/"));
  const others = attachments.filter((a) => !a.mimeType.startsWith("image/"));

  const text =
    others.length === 0
      ? prompt
      : `${prompt}\n\nAttached files:\n${others.map((a) => `- ${a.hostPath}`).join("\n")}`;

  const files = [
    ...images.map((a): PromptFile => ({ uri: Bun.pathToFileURL(a.hostPath).href, name: a.name })),
    ...(mentions === null ? [] : mentionFiles(prompt, mentions.cwd, mentions.kindOf)),
  ];

  return files.length === 0 ? { text } : { text, files };
};

const decodeShellInput = P.decoder(P.ShellInput);

const decodeShellMetadata = P.decoder(P.ShellMetadata);

const decodeFileInput = P.decoder(P.FileInput);

const decodeFiles = P.decoder(P.FilesMetadata);

type ItemStatus = "running" | "completed" | "failed" | "declined";

/** A tool call as its events have described it so far. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: P.Metadata;
  readonly status: ItemStatus;
  /** Its result's text, or its error's message; null while it runs. */
  readonly output: string | null;
  readonly metadata: P.Metadata;
}

/** How a failed call ended: a refused permission or a cancelled question is the user's decline. */
export const failureStatus = (errorType: string): ItemStatus =>
  errorType === "permission.rejected" ? "declined" : "failed";

const changeKind = (status: string | undefined) =>
  Match.value(status).pipe(
    Match.when("added", () => "add" as const),
    Match.when("deleted", () => "delete" as const),
    Match.orElse(() => "modify" as const)
  );

/** The files a result names, else the path the call was given. */
const fileChanges = (call: ToolCall, cwd: string) => {
  const files = decodeFiles(call.metadata)?.files;

  // A result names its files relative to the session's directory.
  if (files !== undefined && files.length > 0)
    return files.map((file) => ({ path: resolve(cwd, file.file), kind: changeKind(file.status) }));
  const path = decodeFileInput(call.input)?.path;

  return path === undefined ? [] : [{ path: resolve(cwd, path), kind: "modify" as const }];
};

const FILE_TOOLS = new Set(["edit", "write"]);

/** OpenCode's built-in tools that a Tool Run counts; `execute` runs code, so `other`. */
const TOOL_KINDS = new Map<string, ToolKind>([
  ["read", "read"],
  ["grep", "search"],
  ["glob", "search"],
  ["webfetch", "fetch"],
  ["websearch", "web-search"],
  ["skill", "skill"],
]);

export const isBrowserAction = (name: string) => /^polaris_browser_[a-z0-9]{1,12}_call$/.test(name);

/** A tool call as a `TurnItem`: `shell` a command, `edit` and `write` a file change. */
export const toolItem = (call: ToolCall, cwd: string): TurnItem => {
  if (call.name === "shell") {
    const input = decodeShellInput(call.input) ?? {};

    return TurnItem.cases.CommandExecution.make({
      id: call.id,
      command: input.command ?? "",
      ...directoryFields(
        input.workdir === undefined ? cwd : directoryFrom(cwd, input.workdir),
        cwd
      ),
      output: call.output ?? "",
      exitCode: decodeShellMetadata(call.metadata)?.exit ?? null,
      status: call.status,
    });
  }

  if (FILE_TOOLS.has(call.name))
    return TurnItem.cases.FileChange.make({
      id: call.id,
      changes: fileChanges(call, cwd),
      status: call.status,
    });

  return TurnItem.cases.ToolCall.make({
    id: call.id,
    name: call.name,
    kind: TOOL_KINDS.get(call.name) ?? "other",
    input: call.input,
    ...(isBrowserAction(call.name) ? browserIdentity(call.input) : null),
    output: call.output,
    status: call.status,
  });
};

export interface ApprovalPrompt {
  readonly kind: ApprovalKind;
  readonly title: string;
  readonly detail: string | null;
  readonly commandText?: string | undefined;
  /** For a tool or a command: its text is all of the request, so it may be answered from that alone. */
  readonly textWhole?: boolean | undefined;
}

/** The `shell` tool's fields in opencode 2.4.3. */
const shellFields = (directories: ReadonlyArray<string>): CommandFields =>
  new Map([
    ["background", flag(CommandNote.background)],
    ["workdir", directory(directories)],
    ["command", harmless],
    ["description", harmless],
    ["timeout", harmless],
  ]);

/** The tool call a request comes from: its input, null when Polaris doesn't have it. */
export interface AskingCall {
  readonly input: P.Metadata | null;
  readonly directories: ReadonlyArray<string>;
}

/** The request names each command it parsed; only the call holds the whole one, and its options. */
const shellPrompt = (request: P.PermissionRequest, { input, directories }: AskingCall) => {
  const [named, ...rest] = request.resources;
  const single = named && named !== "*" && rest.length === 0 ? named : undefined;
  const command = input === null ? undefined : decodeShellInput(input)?.command;

  return {
    kind: "command" as const,
    title: request.resources.join(", "),
    commandText: command ?? single,
    // A call that has only started has no fields yet, so what it asks isn't known.
    ...notedDetail(
      commandNotes(command === undefined ? null : input, shellFields(directories)),
      null
    ),
  };
};

/** How a `permission.asked` request is shown. */
export const permissionPrompt = (
  request: P.PermissionRequest,
  call: AskingCall = { input: null, directories: [] }
): ApprovalPrompt => {
  const resources = request.resources.join(", ");

  return Match.value(request.action).pipe(
    Match.when("shell", () => shellPrompt(request, call)),
    Match.when("edit", () => {
      const patches = (decodeFiles(request.metadata)?.files ?? []).flatMap((file) =>
        file.patch === undefined ? [] : [file.patch]
      );

      return {
        kind: "file-change" as const,
        title: `Edit ${resources}`,
        detail: patches.length === 0 ? null : patches.join("\n"),
      };
    }),
    Match.when("external_directory", () => ({
      kind: "tool" as const,
      title: `Access ${resources} outside the Workspace`,
      detail: null,
      textWhole: true,
    })),
    Match.orElse((action) => ({
      kind: "tool" as const,
      title: resources === "" || resources === "*" ? action : `${action}: ${resources}`,
      detail: null,
    }))
  );
};

/** Allow → once (always if remembered); Deny → reject; Answer → reject, with the text as guidance. */
export const permissionReply = (decision: ApprovalDecision): P.PermissionReplyBody =>
  ApprovalDecision.match(decision, {
    Allow: ({ remember }): P.PermissionReplyBody => ({ decision: remember ? "always" : "once" }),
    Deny: ({ reason }): P.PermissionReplyBody =>
      reason === null ? { decision: "reject" } : { decision: "reject", message: reason },
    Answer: ({ text }): P.PermissionReplyBody => ({ decision: "reject", message: text }),
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: (): P.PermissionReplyBody => ({ decision: "reject" }),
  });

type FormField = P.FormInfo["fields"][number];

const asked = (field: FormField) => field.description ?? field.title ?? field.key;

/** How a form (OpenCode's `question` tool) is shown: its first field, with the others in the detail. */
export const formPrompt = (
  form: P.FormInfo
): ApprovalPrompt & {
  readonly options: ReadonlyArray<string>;
  readonly questions: ReadonlyArray<ApprovalQuestion>;
} => {
  const [first, ...rest] = form.fields;

  return {
    kind: "question",
    title: first === undefined ? form.title : asked(first),
    detail: rest.length === 0 ? null : rest.map(asked).join("\n"),
    options: first?.options?.map((option) => option.label) ?? [],
    questions: form.fields.map(
      (field) =>
        new ApprovalQuestion({
          header: field.title ?? field.key,
          question: asked(field),
          options: (field.options ?? []).map(
            (o) => new QuestionOption({ label: o.label, description: o.description ?? o.label })
          ),
          multiSelect: field.type === "multiselect",
        })
    ),
  };
};

/** A field's answer in the shape its type takes: a multiselect's is a list, option labels become values. */
const fieldAnswer = (field: FormField, chosen: ReadonlyArray<string>) => {
  const values = chosen.map(
    (label) => field.options?.find((option) => option.label === label)?.value ?? label
  );

  return field.type === "multiselect" ? values : (values[0] ?? "");
};

/** Answer → each field's own answer, else the text; Allow → each field's first option; Deny → null (cancel). */
export const formReply = (form: P.FormInfo, decision: ApprovalDecision): P.FormReplyBody | null => {
  const reply = (pick: (field: FormField, index: number) => ReadonlyArray<string>) => ({
    answer: Object.fromEntries(
      form.fields.map((field, index) => [field.key, fieldAnswer(field, pick(field, index))])
    ),
  });

  return ApprovalDecision.match(decision, {
    Allow: (): P.FormReplyBody | null =>
      reply((field) => (field.options?.[0] === undefined ? [] : [field.options[0].label])),
    Deny: () => null,
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: () => null,
    Answer: ({ text, answers }) =>
      reply((_, index) => {
        const own = answers?.[index];

        return own !== undefined && own.length > 0 ? own : [text];
      }),
  });
};
