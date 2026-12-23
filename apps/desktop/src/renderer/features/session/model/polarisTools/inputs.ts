/**
 * The Polaris tools' inputs as the rows read them (`apps/daemon/src/mcp/tools`), loosely: a
 * field the row doesn't need, or one an older Daemon left out, never hides the call.
 */
import { Option, Schema } from "effect";
import type { ToolCallItem } from "./types.ts";

const Str = Schema.String;

const opt = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema);

const List = <S extends Schema.Top>(schema: S) => opt(Schema.Array(schema));

export const Selection = Schema.Struct({
  harness: opt(Str),
  model: opt(Str),
  serviceTier: opt(Schema.NullOr(Str)),
});

export const Worker = Schema.Struct({
  host: opt(Str),
  selection: opt(Schema.NullOr(Selection)),
  session: opt(Str),
});

/** A Loop's exit condition, as `plan` declares it (ADR 0122). */
export const Until = Schema.TaggedUnion({
  Command: { command: opt(Str) },
  Count: { of: opt(Schema.Struct({ severity: opt(Str) })), atMost: opt(Schema.Number) },
  Checks: {},
});

export const TaskDef = Schema.Struct({
  id: opt(Str),
  loop: opt(Schema.NullOr(Schema.Struct({ until: opt(Until), cap: opt(Schema.Number) }))),
  title: opt(Str),
  kind: opt(Str),
  deps: opt(Schema.NullOr(Schema.Array(Str))),
  area: opt(Schema.NullOr(Schema.Array(Str))),
  brief: opt(Schema.NullOr(Str)),
});

const Operation = Schema.TaggedUnion({
  Add: { task: opt(TaskDef) },
  Edit: { taskId: opt(Str), task: opt(TaskDef) },
  Cancel: { taskId: opt(Str) },
});

export const PlanInput = Schema.Struct({
  start: opt(Schema.Struct({ name: opt(Str) })),
  operations: List(Operation),
});

export const DispatchInput = Schema.Struct({
  tasks: List(Schema.Struct({ taskId: Str, worker: opt(Worker) })),
  defaultWorker: opt(Worker),
});

export const Receipt = Schema.TaggedUnion({
  Verified: { label: opt(Str) },
  Reported: { label: opt(Str), exitCode: opt(Schema.NullOr(Schema.Number)) },
});

export const ReviewInput = Schema.Struct({
  task: opt(Str),
  revision: opt(Schema.Number),
  action: opt(
    Schema.TaggedUnion({
      Approve: {},
      Accept: { mergedHead: opt(Str), receipts: List(Receipt) },
      SendBack: { reason: opt(Str), worker: opt(Worker) },
      Stop: { reason: opt(Str) },
      HandUp: { reason: opt(Schema.NullOr(Str)) },
    })
  ),
});

export const AnswerInput = Schema.Struct({
  action: opt(
    Schema.TaggedUnion({
      Question: { task: opt(Str), text: opt(Str) },
      Proposal: { proposalId: opt(Str), accept: opt(Schema.Boolean), reason: opt(Str) },
    })
  ),
});

export const MessageInput = Schema.Struct({ to: opt(Str), text: opt(Str) });

export const LoopInput = Schema.Struct({
  task: opt(Str),
  action: opt(
    Schema.TaggedUnion({
      End: { reason: opt(Schema.NullOr(Str)) },
      RaiseCap: { cap: opt(Schema.Number) },
      Tighten: { until: opt(Until) },
      Recheck: {},
      HandUp: { reason: opt(Schema.NullOr(Str)) },
    })
  ),
});

export const SetStateInput = Schema.Struct({
  action: opt(
    Schema.TaggedUnion({
      Pause: {},
      Resume: {},
      Complete: {},
      Archive: {},
      HandOver: { summary: opt(Str), selection: opt(Schema.NullOr(Selection)) },
    })
  ),
});

export const ReadWorkerInput = Schema.Struct({
  task: opt(Str),
  turns: opt(Schema.Number),
  since: opt(Schema.Number),
});

export const SessionsInput = Schema.Struct({ scope: opt(Str), query: opt(Str) });

export const SearchHistoryInput = Schema.Struct({
  query: opt(Str),
  scope: opt(Str),
  session: opt(Str),
});

export const ReadHistoryInput = Schema.Struct({
  session: opt(Str),
  turns: opt(Schema.Number),
  since: opt(Schema.Number),
});

export const WaitInput = Schema.Struct({ task: opt(Str), timeoutSeconds: opt(Schema.Number) });

export const NotifyInput = Schema.Struct({ title: opt(Str), body: opt(Str) });

/** `request_secret`: the card's label; its reason stays in the raw call. */
export const RequestSecretInput = Schema.Struct({ label: opt(Str) });

export const BlockInput = Schema.Struct({ on: List(Str), reason: opt(Str) });

export const WaitingOnInput = Schema.Struct({ what: opt(Str), minutes: opt(Schema.Number) });

export const ProgressInput = Schema.Struct({
  note: opt(Str),
  completed: opt(Schema.NullOr(Schema.Number)),
  total: opt(Schema.NullOr(Schema.Number)),
});

export const Question = Schema.Struct({
  id: opt(Str),
  to: opt(Str),
  text: opt(Str),
  blocking: opt(Schema.Boolean),
});

/** `ask`, flat as Daemons since ENG-1234 send it, or nested in `question` as older ones did. */
export const AskInput = Schema.Union([Schema.Struct({ question: Question }), Question]);

/** A flat `claim` receipt: `{ label, text }` is reported; a command or item reference is checked. */
const FlatReceipt = Schema.Struct({
  label: opt(Str),
  text: opt(Str),
  exitCode: opt(Schema.NullOr(Schema.Number)),
});

const claimBody = <R extends Schema.Top>(receipt: R) =>
  Schema.Struct({
    branch: opt(Str),
    head: opt(Str),
    commits: List(Str),
    receipts: List(receipt),
    notDone: List(Str),
    followups: List(Str),
    questions: List(Question),
    outsideArea: List(Schema.Struct({ path: opt(Str), reason: opt(Str) })),
    decisions: List(Str),
    summary: opt(Str),
  });

/** `claim`, flat as Daemons since ENG-1143 send it, or nested in `claim` as older ones did. */
export const ClaimInput = Schema.Union([
  Schema.Struct({ claim: claimBody(Receipt) }),
  claimBody(FlatReceipt),
]);

/** A flat receipt as the tagged one the checks list reads. */
export const taggedReceipt = ({
  text,
  ...receipt
}: typeof FlatReceipt.Type): typeof Receipt.Type =>
  text === undefined
    ? Receipt.cases.Verified.make(receipt.label === undefined ? {} : { label: receipt.label })
    : Receipt.cases.Reported.make(receipt);

export const ProposeInput = Schema.Struct({ task: opt(TaskDef) });

/** The call's input as `schema` reads it; empty when it doesn't, so the row still shows. */
export const decodeInput = <S extends Schema.Decoder<object>>(
  schema: S,
  item: ToolCallItem
): S["Type"] => Option.getOrElse(Schema.decodeUnknownOption(schema)(item.input), () => ({}));

/** `session_control` (and older `sessions` calls): start, send and stop act on a session. */
export const SessionsActInput = Schema.Struct({
  verb: opt(Str),
  sessionId: opt(Str),
  prompt: opt(Str),
  harness: opt(Str),
});

export const LogbookReadInput = Schema.Struct({ task: opt(Str), since: opt(Schema.Number) });

export const LogbookNoteInput = Schema.Struct({ task: opt(Str), text: opt(Str) });

export const DaemonLogsInput = Schema.Struct({ lines: opt(Schema.Number), stream: opt(Str) });

export const DataInput = Schema.Struct({
  source: opt(Str),
  table: opt(Str),
  sql: opt(Str),
  reason: opt(Str),
});

export const TracesInput = Schema.Struct({
  turn: opt(Schema.Union([Schema.Number, Str])),
  route: opt(Str),
  service: opt(Str),
  status: opt(Str),
  id: opt(Str),
  trace: opt(Str),
  span: opt(Str),
  name: opt(Str),
  seconds: opt(Schema.Number),
  until: opt(Str),
  sinceMinutes: opt(Schema.Number),
});

export const SettingsInput = Schema.Struct({
  verb: opt(Str),
  key: opt(Str),
  value: opt(Schema.Json),
});

export const OriginsInput = Schema.Struct({ path: opt(Str), lines: opt(Str), commit: opt(Str) });

export const SendRequestInput = Schema.Struct({
  method: opt(Str),
  url: opt(Str),
  file: opt(Str),
  name: opt(Str),
});

export const DocsInput = Schema.Struct({ question: opt(Str), page: opt(Str) });

export const ProfileInput = Schema.Struct({
  command: List(Str),
  process: opt(Schema.Number),
  attach: opt(Schema.Number),
  id: opt(Str),
});

export const ImportInput = Schema.Struct({ path: opt(Str) });

/** `sweep_start {importPath}` imports a report (ENG-1237; was `vulnerabilities_import {path}`). */
export const SweepImportInput = Schema.Struct({ importPath: opt(Str) });

/** `vulnerability_record {id, …}` updates one (ENG-1237; was `vulnerability_update`). */
export const RecordUpdateInput = Schema.Struct({ id: opt(Str) });
