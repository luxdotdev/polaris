/**
 * A Polaris tool call as its row reads it (DESIGN.md, Polaris tools in the conversation): the
 * verb and subject in glossary words, the well it opens to, Polaris's reply, and the raw call.
 */
import type { Schema } from "effect";
import { polarisTool } from "../runs.ts";
import * as inputs from "./inputs.ts";
import * as data from "./data.ts";
import * as history from "./history.ts";
import * as inspection from "./inspection.ts";
import { decodeInput } from "./inputs.ts";
import * as lead from "./lead.ts";
import { loop } from "./loop.ts";
import { outputText, parseResult, type ToolResult } from "./result.ts";
import { loggedSend } from "./sendLookup.ts";
import { notify, requestSecret, waitForCommand } from "./session.ts";
import type { Built, PolarisToolView, Refusal, ToolCallItem } from "./types.ts";
import * as visualization from "./visualization.ts";
import * as vulnerabilities from "./vulnerabilities.ts";
import { viewResult } from "./vulnerabilityView.ts";
import * as worker from "./worker.ts";
import { scrubIds } from "./ids.ts";
import { explained, harnessFailure, refusalDetail } from "./refusals.ts";

export { type BannerRecord, secretEnding, withBanner } from "./session.ts";

export type * from "./types.ts";

export {
  revisedAmong,
  revisedBy,
  revisedIds,
  type VisualizationView,
  visualizationTurns,
  visualizationView,
} from "./visualization.ts";

type Builder = (item: ToolCallItem, result: ToolResult | null) => Built;

/** A tool's builder over its input as its schema reads it. */
const tool =
  <S extends Schema.Decoder<object>>(
    schema: S,
    build: (input: S["Type"], result: ToolResult | null) => Built
  ): Builder =>
  (item, result) =>
    build(decodeInput(schema, item), result);

/** `sessions` lists; older `sessions` calls with start, send or stop acted on one session. */
const sessionsRow: Builder = (item, result) => {
  const act = decodeInput(inputs.SessionsActInput, item);

  if (act.verb === undefined || act.verb === "list")
    return history.sessions(decodeInput(inputs.SessionsInput, item), result);

  return inspection.sessionAction(act, result);
};

/** An import through `sweep_start {importPath}` reads as `vulnerabilities_import` did. */
const isImport = (name: string, item: ToolCallItem) =>
  name === "sweep_start" && decodeInput(inputs.SweepImportInput, item).importPath !== undefined;

/** An update through `vulnerability_record {id}` reads as `vulnerability_update` did. */
const isUpdate = (name: string, item: ToolCallItem) =>
  name === "vulnerability_record" && decodeInput(inputs.RecordUpdateInput, item).id !== undefined;

const sweepStartRow = vulnerabilities.viewed("sweep_start", vulnerabilities.sweepStart);

const recordRow = vulnerabilities.viewed("vulnerability_record", vulnerabilities.record);

const updateRow = vulnerabilities.viewed("vulnerability_update", vulnerabilities.update);

const BUILDERS = new Map<string, Builder>([
  ["plan", tool(inputs.PlanInput, lead.plan)],
  ["dispatch", tool(inputs.DispatchInput, lead.dispatch)],
  ["review", tool(inputs.ReviewInput, lead.review)],
  ["answer", tool(inputs.AnswerInput, lead.answer)],
  ["status", () => lead.status()],
  ["set_state", tool(inputs.SetStateInput, lead.setState)],
  ["loop", tool(inputs.LoopInput, loop)],
  ["read_worker", tool(inputs.ReadWorkerInput, lead.readWorker)],
  ["sessions", (item, result) => sessionsRow(item, result)],
  [
    "session_control",
    (item, result) => inspection.sessionAction(decodeInput(inputs.SessionsActInput, item), result),
  ],
  ["search_history", tool(inputs.SearchHistoryInput, history.searchHistory)],
  ["read_history", tool(inputs.ReadHistoryInput, history.readHistory)],
  ["message", tool(inputs.MessageInput, worker.message)],
  ["block", tool(inputs.BlockInput, worker.block)],
  ["progress", tool(inputs.ProgressInput, worker.progress)],
  ["waiting_on", tool(inputs.WaitingOnInput, worker.waitingOn)],
  ["ask", tool(inputs.AskInput, worker.ask)],
  ["claim", tool(inputs.ClaimInput, worker.claim)],
  ["propose", tool(inputs.ProposeInput, worker.propose)],
  ["wait_for_command", tool(inputs.WaitInput, waitForCommand)],
  ["notify", tool(inputs.NotifyInput, notify)],
  ["visualize", tool(visualization.VisualizeInput, visualization.visualize)],
  ["request_secret", tool(inputs.RequestSecretInput, requestSecret)],
  ["logbook_read", tool(inputs.LogbookReadInput, inspection.logbookRead)],
  ["logbook_note", tool(inputs.LogbookNoteInput, inspection.logbookNote)],
  ["daemon_logs", tool(inputs.DaemonLogsInput, inspection.daemonLogs)],
  ["desktop_view", () => inspection.desktopView()],
  ["settings", tool(inputs.SettingsInput, inspection.settings)],
  ["docs", tool(inputs.DocsInput, inspection.docs)],
  ["origins", tool(inputs.OriginsInput, inspection.origins)],
  ["profile", tool(inputs.ProfileInput, inspection.profile)],
  [
    "send_request",
    (item, result) => ({
      ...inspection.sendRequest(decodeInput(inputs.SendRequestInput, item), result),
      send: result === null ? null : loggedSend(item),
    }),
  ],
  ["vulnerabilities_import", tool(inputs.ImportInput, inspection.vulnerabilitiesImport)],
  ["data_sources", (_, result) => data.dataSources(result)],
  ["describe", tool(inputs.DataInput, data.describe)],
  ["query", tool(inputs.DataInput, data.query)],
  ["execute", tool(inputs.DataInput, data.execute)],
  ["traces", tool(inputs.TracesInput, data.traces)],
  ["trace", tool(inputs.TracesInput, data.trace)],
  ["span", tool(inputs.TracesInput, data.span)],
  ["trace_stats", tool(inputs.TracesInput, data.traceStats)],
  ["trace_errors", tool(inputs.TracesInput, data.traceErrors)],
  ["trace_capture", tool(inputs.TracesInput, data.traceCapture)],
  ["trace_compare", tool(inputs.TracesInput, data.traceCompare)],
  ["compare", () => data.compare()],
  [
    "sweep_start",
    (item, result) =>
      isImport("sweep_start", item)
        ? inspection.vulnerabilitiesImport(
            { path: decodeInput(inputs.SweepImportInput, item).importPath ?? "" },
            result
          )
        : sweepStartRow(item),
  ],
  [
    "vulnerability_record",
    (item) => (isUpdate("vulnerability_record", item) ? updateRow(item) : recordRow(item)),
  ],
  ["vulnerability_update", updateRow],
  [
    "vulnerability_dismiss",
    vulnerabilities.viewed("vulnerability_dismiss", vulnerabilities.dismiss),
  ],
  ["sweep_finish", vulnerabilities.viewed("sweep_finish", vulnerabilities.sweepFinish)],
  ["vulnerabilities", vulnerabilities.viewed("vulnerabilities", vulnerabilities.query)],
]);

const unknownTool = (name: string): Built => {
  const words = name.replaceAll("_", " ");

  return {
    head: {
      verbs: [`Running ${words}`, `Ran ${words}`, `run ${words}`],
      subject: null,
      detail: [],
      caption: null,
    },
    well: null,
    links: [],
  };
};

const REFUSAL_CAPTION = new Map([
  ["E-RATE", "rate-limited"],
  ["declined", "declined"],
]);

const VULNERABILITY_TOOLS = new Set([
  "sweep_start",
  "vulnerability_record",
  "vulnerability_update",
  "vulnerability_dismiss",
  "sweep_finish",
  "vulnerabilities",
]);

/** Polaris's reply as the row reads it; the Vulnerability tools' rows read only their view. */
const resultOf = (name: string, item: ToolCallItem, text: string) =>
  VULNERABILITY_TOOLS.has(name) && !isImport(name, item) ? viewResult(item) : parseResult(text);

/** A failed call's message: the Harness's failure in words, else Polaris's first line. */
const failureMessage = (result: ToolResult | null, text: string) => {
  const known = harnessFailure(text);

  if (known !== null) return known;

  if (result !== null && result.summary !== "") return result.summary.replace(/^Error: /, "");

  return text === "" ? "The call didn't reach Polaris" : "The call failed";
};

/** A finding Polaris returned, or the Harness's own failure when it never reached Polaris. */
const refusalOf = (item: ToolCallItem, result: ToolResult | null, text: string): Refusal | null => {
  if (result?.refusal != null) return explained(result.refusal);

  if (item.status === "declined")
    return { code: "declined", message: "You declined the call", fix: null };

  if (item.status !== "failed") return null;

  return explained({ code: "failed", message: failureMessage(result, text), fix: null });
};

// Claude Code keeps a reply past its limit in a file: "Error: result (… characters…) exceeds…".
const TOO_LONG = /^Error: result \([\d,]+ characters/;

/** Polaris's first line in words, ids short; null when it says nothing the row doesn't. */
const replyOf = (result: ToolResult | null) => {
  const summary = (result?.summary ?? "").replace(/\.$/, "");

  if (summary === "") return null;

  if (TOO_LONG.test(summary))
    return "Too long for the agent to read inline; it was saved to a file";

  return `${scrubIds(summary)}${revisionText(result)}`;
};

const revisionText = (result: ToolResult | null) =>
  result?.revision != null && result.revision > 0 ? ` · revision ${result.revision}` : "";

const noticeOf = (name: string, item: ToolCallItem) => {
  if (name !== "notify") return null;

  const { title = "", body = "" } = decodeInput(inputs.NotifyInput, item);

  return { title, body };
};

/** The row for a Polaris tool call; null for any other tool. */
export const polarisToolView = (item: ToolCallItem): PolarisToolView | null => {
  const name = polarisTool(item.name);

  if (name === null) return null;

  const running = item.status === "running";
  const text = running ? "" : outputText(item);
  const result = running ? null : resultOf(name, item, text);
  const refusal = refusalOf(item, result, text);
  const built = BUILDERS.get(name)?.(item, result) ?? unknownTool(name);
  const { verbs, subject, detail, caption } = built.head;

  const base = {
    tool: name,
    subject,
    links: built.links,
    sessions: built.sessions ?? [],
    vulnerabilities: built.vulnerabilities ?? null,
    send: built.send ?? null,
    notice: noticeOf(name, item),
    raw: { name: item.name, input: JSON.stringify(item.input, null, 2) ?? "", output: text },
  };

  if (running)
    return {
      ...base,
      phase: "pending",
      verb: verbs[0],
      detail,
      caption,
      well: null,
      refusal: null,
      reply: null,
    };

  if (refusal !== null)
    return {
      ...base,
      phase: "refused",
      verb: `Didn't ${verbs[2]}`,
      detail: [{ text: refusalDetail(refusal) }],
      caption: REFUSAL_CAPTION.get(refusal.code) ?? "rejected",
      well: null,
      refusal,
      reply: `Nothing changed${revisionText(result)}`,
    };

  return {
    ...base,
    phase: "done",
    verb: verbs[1],
    detail,
    caption,
    well: built.well,
    refusal: null,
    reply: built.reply !== undefined ? built.reply : replyOf(result),
  };
};
