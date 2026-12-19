/**
 * Runtime schemas for the OpenCode 2 `/api` payloads the driver consumes.
 *
 * The types in `generated/` come from the server's own `/openapi.json`; these
 * schemas validate the subset of fields the driver reads, and each is checked
 * against its generated type at compile time (`conforms` below), so a new
 * OpenCode that renames or retypes one of them fails `bun run typecheck`.
 * Unknown fields are ignored on decode. A Model's and a provider's `settings`
 * (which can hold API keys) are never decoded (ADR 0001).
 */
import { Option, Schema } from "effect";
import { OpenCodeUsageLimits } from "../limits/opencode.ts";
import type * as Gen from "./generated/openapi.ts";

const Metadata = Schema.Record(Schema.String, Schema.Unknown);

/** A tool's input or metadata before its own shape is decoded. */
export type Metadata = typeof Metadata.Type;

const OptionalString = Schema.optional(Schema.String);

/** A received payload as `JSON.parse` left it; each consumer decodes it with its own schema. */
export const Payload = Schema.Unknown;

export type Payload = typeof Payload.Type;

/** One SSE `data:` payload from `GET /api/event`; `created` is epoch milliseconds. */
export const Envelope = Schema.Struct({
  type: Schema.String,
  created: Schema.optional(Schema.Number),
  data: Schema.Unknown,
});

/** Most `/api` answers wrap their value in `data`. */
export const Data = Schema.Struct({ data: Schema.Unknown });

export const ModelRef = Schema.Struct({
  id: Schema.String,
  providerID: Schema.String,
  variant: OptionalString,
});

export type ModelRef = typeof ModelRef.Type;

export const PermissionRule = Schema.Struct({
  action: Schema.String,
  resource: Schema.String,
  effect: Schema.Literals(["allow", "deny", "ask"]),
});

export type PermissionRuleset = ReadonlyArray<typeof PermissionRule.Type>;

export const SessionInfo = Schema.Struct({
  id: Schema.String,
  parentID: OptionalString,
  title: OptionalString,
  agent: OptionalString,
  model: Schema.optional(ModelRef),
});

/** `GET /api/session/active`: the sessions whose agent runs now; the others are idle. */
export const ActiveSessions = Schema.Record(Schema.String, Schema.Unknown);

/** `GET /api/info`: only OpenCode 2 serves it. */
export const ServerInfo = Schema.Struct({ version: Schema.String });

const OfSession = { sessionID: Schema.String };

export const SessionEvent = Schema.Struct(OfSession);

export const SessionCreated = Schema.Struct({
  ...OfSession,
  parentID: OptionalString,
  title: OptionalString,
  agent: OptionalString,
  model: Schema.optional(ModelRef),
});

export const SessionRenamed = Schema.Struct({ ...OfSession, title: Schema.String });

/** What waits in a session's inbox: a user message, or a note OpenCode wrote itself. */
export const InboxEnqueued = Schema.Struct({
  ...OfSession,
  inboxID: Schema.String,
  item: Schema.Struct({
    type: Schema.String,
    payload: Schema.optional(Schema.Unknown),
  }),
});

/** An inbox item left the inbox: delivered to the agent, or cancelled before it was. */
export const InboxSettled = Schema.Struct({ ...OfSession, inboxID: Schema.String });

/** A user or synthetic inbox item's payload; a compaction's has neither field. */
export const InboxPayload = Schema.Struct({
  text: OptionalString,
  metadata: Schema.optional(Metadata),
});

/** A background Subagent's report, as the synthetic inbox item's metadata names it. */
export const SubagentReport = Schema.Struct({
  source: Schema.Literal("subagent"),
  childID: Schema.String,
});

export const StructuredError = Schema.Struct({ type: Schema.String, message: Schema.String });

export const ExecutionFailed = Schema.Struct({ ...OfSession, error: StructuredError });

export const Tokens = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  reasoning: Schema.Number,
  cache: Schema.Struct({ read: Schema.Number, write: Schema.Number }),
});

export type Tokens = typeof Tokens.Type;

export const StepStarted = Schema.Struct({ ...OfSession, model: ModelRef });

export const StepEnded = Schema.Struct({ ...OfSession, tokens: Tokens });

const OfContent = { ...OfSession, assistantMessageID: Schema.String, ordinal: Schema.Number };

/** `session.text.started` and `session.reasoning.started`. */
export const ContentStarted = Schema.Struct(OfContent);

export const ContentDelta = Schema.Struct({ ...OfContent, delta: Schema.String });

export const ContentEnded = Schema.Struct({ ...OfContent, text: Schema.String });

const OfTool = { ...OfSession, id: Schema.String };

export const ToolInputStarted = Schema.Struct({
  ...OfTool,
  assistantMessageID: Schema.String,
  name: Schema.String,
});

export const ToolCalled = Schema.Struct({
  ...OfTool,
  assistantMessageID: Schema.String,
  input: Metadata,
});

export const ToolProgress = Schema.Struct({ ...OfTool, metadata: Metadata });

const ToolContent = Schema.Array(
  Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })
);

export const ToolSuccess = Schema.Struct({
  ...OfTool,
  content: ToolContent,
  metadata: Schema.optional(Metadata),
});

export const ToolFailed = Schema.Struct({
  ...OfTool,
  error: StructuredError,
  metadata: Schema.optional(Metadata),
});

export const CompactionStarted = Schema.Struct({
  ...OfSession,
  reason: Schema.Literals(["auto", "manual"]),
});

export const CompactionEnded = Schema.Struct({
  ...OfSession,
  reason: Schema.Literals(["auto", "manual"]),
  tokens: Schema.optional(Tokens),
});

export const AssistantMessage = Schema.Struct({
  type: Schema.Literal("assistant"),
  id: Schema.String,
  content: Schema.Array(Schema.Unknown),
});

export const RunningTool = Schema.Struct({
  type: Schema.Literal("tool"),
  id: Schema.String,
  name: Schema.String,
  state: Schema.Struct({ status: Schema.Literal("running"), input: Metadata }),
});

export const PermissionRequest = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  action: Schema.String,
  source: Schema.optional(
    Schema.Struct({ type: Schema.Literal("tool"), id: Schema.String, messageID: OptionalString })
  ),
  resources: Schema.Array(Schema.String),
  metadata: Schema.optional(Metadata),
});

export type PermissionRequest = typeof PermissionRequest.Type;

export const PermissionReplied = Schema.Struct({ ...OfSession, requestID: Schema.String });

/** A form's field; the driver reads what a question needs, whatever the field's type. */
export const FormField = Schema.Struct({
  key: Schema.String,
  type: Schema.String,
  title: OptionalString,
  description: OptionalString,
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({ value: Schema.String, label: Schema.String, description: OptionalString })
    )
  ),
});

export const FormInfo = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  title: Schema.String,
  fields: Schema.Array(FormField),
});

export type FormInfo = typeof FormInfo.Type;

export const FormCreated = Schema.Struct({ form: FormInfo });

/** `form.replied` and `form.cancelled`. */
export const FormSettled = Schema.Struct({ id: Schema.String, sessionID: Schema.String });

/** A Model as `GET /api/model` lists it; `settings`, `headers` and `body` are never decoded. */
export const ModelInfo = Schema.Struct({
  id: Schema.String,
  providerID: Schema.String,
  name: OptionalString,
  status: OptionalString,
  enabled: Schema.optional(Schema.Boolean),
  variants: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
  limit: Schema.optional(Schema.Struct({ context: Schema.Number })),
});

export type ModelInfo = typeof ModelInfo.Type;

export const Models = Schema.Array(ModelInfo);

/** A provider's id and name only: its `settings` hold its key. */
export const Providers = Schema.Array(Schema.Struct({ id: Schema.String, name: OptionalString }));

export const Command = Schema.Struct({ name: Schema.String, description: OptionalString });

export const Commands = Schema.Array(Command);

/** A Skill; its `content` (the SKILL.md body) is not read. */
export const Skill = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: OptionalString,
});

export const Skills = Schema.Array(Skill);

/** `GET /api/experimental/usage/limits`: the OpenCode Go allowance; null when not signed in. */
export const UsageLimits = OpenCodeUsageLimits;

export type UsageLimits = OpenCodeUsageLimits;

/** The tool inputs and metadata the driver reads; each tool's own shape, decoded leniently. */
export const ShellInput = Schema.Struct({ command: OptionalString, workdir: OptionalString });

export const ShellMetadata = Schema.Struct({ exit: Schema.optional(Schema.NullOr(Schema.Int)) });

export const FileInput = Schema.Struct({ path: OptionalString });

/** `edit` and `write` results, and an `edit` permission request: the files changed, with patches. */
export const FilesMetadata = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({ file: Schema.String, status: OptionalString, patch: OptionalString })
  ),
});

export const SubagentInput = Schema.Struct({
  agent: OptionalString,
  description: OptionalString,
});

/** A lenient decoder: none when the payload doesn't match. */
export const decoder = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const decode = Schema.decodeUnknownOption(schema);

  return (input: Payload): S["Type"] | null => Option.getOrNull(decode(input));
};

const decodeData = decoder(Data);

/** The `data` of an `/api` answer, decoded; null when it is absent, null or another shape. */
export const dataDecoder = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const decode = decoder(schema);

  return (input: Payload): S["Type"] | null => {
    const wrapped = decodeData(input);

    return wrapped === null ? null : decode(wrapped.data);
  };
};

// ---------------------------------------------------------------------------
// Compile-time conformance with the generated types

type Conforms<Generated, S extends { readonly Type: unknown }> = [Generated] extends [S["Type"]]
  ? true
  : false;

const conforms = <_ extends true>() => undefined;

conforms<Conforms<Gen.Session_Info, typeof SessionInfo>>();

conforms<Conforms<Gen.InfoResponse, typeof ServerInfo>>();

conforms<Conforms<Gen.Permission_Rule, typeof PermissionRule>>();

conforms<Conforms<Gen.session_created["data"], typeof SessionCreated>>();

conforms<Conforms<Gen.session_renamed["data"], typeof SessionRenamed>>();

conforms<Conforms<Gen.session_inbox_enqueued["data"], typeof InboxEnqueued>>();

conforms<Conforms<Gen.session_inbox_delivered["data"], typeof InboxSettled>>();

conforms<Conforms<Gen.session_inbox_cancelled["data"], typeof InboxSettled>>();

conforms<Conforms<Gen.session_execution_started["data"], typeof SessionEvent>>();

conforms<Conforms<Gen.session_execution_succeeded["data"], typeof SessionEvent>>();

conforms<Conforms<Gen.session_execution_interrupted["data"], typeof SessionEvent>>();

conforms<Conforms<Gen.session_execution_failed["data"], typeof ExecutionFailed>>();

conforms<Conforms<Gen.session_step_started["data"], typeof StepStarted>>();

conforms<Conforms<Gen.session_step_ended["data"], typeof StepEnded>>();

conforms<Conforms<Gen.session_text_started["data"], typeof ContentStarted>>();

conforms<Conforms<Gen.session_text_delta["data"], typeof ContentDelta>>();

conforms<Conforms<Gen.session_text_ended["data"], typeof ContentEnded>>();

conforms<Conforms<Gen.session_reasoning_started["data"], typeof ContentStarted>>();

conforms<Conforms<Gen.session_reasoning_delta["data"], typeof ContentDelta>>();

conforms<Conforms<Gen.session_reasoning_ended["data"], typeof ContentEnded>>();

conforms<Conforms<Gen.session_tool_input_started["data"], typeof ToolInputStarted>>();

conforms<Conforms<Gen.session_tool_called["data"], typeof ToolCalled>>();

conforms<Conforms<Gen.session_tool_progress["data"], typeof ToolProgress>>();

conforms<Conforms<Gen.session_tool_success["data"], typeof ToolSuccess>>();

conforms<Conforms<Gen.session_tool_failed["data"], typeof ToolFailed>>();

conforms<Conforms<Gen.session_compaction_started["data"], typeof CompactionStarted>>();

conforms<Conforms<Gen.session_compaction_ended["data"], typeof CompactionEnded>>();

conforms<Conforms<Gen.Session_Message_Assistant, typeof AssistantMessage>>();

conforms<
  Conforms<
    Gen.Session_Message_Assistant_Tool & { state: Gen.Session_Message_ToolState_Running },
    typeof RunningTool
  >
>();

conforms<Conforms<Gen.permission_asked["data"], typeof PermissionRequest>>();

conforms<Conforms<Gen.Permission_Request, typeof PermissionRequest>>();

conforms<Conforms<Gen.permission_replied["data"], typeof PermissionReplied>>();

conforms<Conforms<Gen.Form_Info, typeof FormInfo>>();

conforms<Conforms<Gen.form_created["data"], typeof FormCreated>>();

conforms<Conforms<Gen.form_replied["data"], typeof FormSettled>>();

conforms<Conforms<Gen.form_cancelled["data"], typeof FormSettled>>();

conforms<Conforms<Gen.Model_Info, typeof ModelInfo>>();

conforms<Conforms<Gen.Command_Info, typeof Command>>();

conforms<Conforms<Gen.Skill_Info, typeof Skill>>();

conforms<Conforms<Gen.UsageLimits_Info, typeof UsageLimits>>();

/** Wire shapes the driver sends; typed against the generated request bodies. */
export type SessionCreateBody = Gen.SessionCreateBody;

export type SessionUpdateBody = Gen.SessionUpdateBody;

export type PromptBody = Gen.PromptBody;

export type CommandBody = Gen.CommandBody;

export type CompactBody = Gen.CompactBody;

export type SwitchModelBody = Gen.SwitchModelBody;

export type SwitchAgentBody = Gen.SwitchAgentBody;

export type PermissionReplyBody = Gen.PermissionReplyBody;

export type FormReplyBody = Gen.FormReplyBody;

export type InstructionEntryBody = Gen.InstructionEntryBody;

/** Every body the driver sends. */
export type Outgoing =
  | SessionCreateBody
  | SessionUpdateBody
  | PromptBody
  | CommandBody
  | CompactBody
  | SwitchModelBody
  | SwitchAgentBody
  | PermissionReplyBody
  | FormReplyBody
  | InstructionEntryBody;
