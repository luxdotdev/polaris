/**
 * The Remote catalog's tools (README: The Remote catalog). `hosts` asks every registered Host
 * at once; `delegate` and `session` resolve `host` here (by the session they name, when it is
 * left out) and run on that Host unchanged.
 */
import {
  DelegateInput,
  REMOTE_MORE_WORK,
  type RemoteHostSummary,
  SessionToolInput,
} from "@polaris/protocol";
import { Result, Schema } from "effect";
import type { HostLinkRow } from "../db/schema.ts";
import type { RegistryStore } from "../registry/store.ts";
import type { HostCalls } from "./hostCalls.ts";
import { RPC_TIMEOUT_MS } from "./hostCalls.ts";
import { type HostView, hostsStructured, hostsText } from "./hostsText.ts";
import {
  failed,
  type Fixable,
  failure,
  finding,
  fromHost,
  success,
  type ToolResult,
} from "./result.ts";

/** How long `hosts` waits for each Host's summary before showing it Offline. */
export const SUMMARY_TIMEOUT_MS = 5_000;

/** The most time a dial may take, retrying a relay that refuses the upgrade. */
export const DIAL_BUDGET_MS = 15_000;

/** What the request handler learns from a tool call, for `gateway.request`. */
export interface CallFacts {
  hostId: string | null;
  wait: number | null;
  requestId: boolean;
}

/** A call's arguments, parsed as JSON at the request's boundary. */
export type ToolArguments = { readonly [key: string]: Schema.Json };

export interface ToolCall {
  readonly token: string;
  readonly personId: string;
  readonly name: string;
  readonly args: ToolArguments;
  /** Epoch ms by which the answer must be back (55 s after the request). */
  readonly deadline: number;
  readonly facts: CallFacts;
}

/** Unknown fields are refused, so nothing the catalog doesn't list reaches a Host. */
const strict = { onExcessProperty: "error" } as const;

const decodeDelegate = Schema.decodeUnknownResult(DelegateInput);

const decodeSession = Schema.decodeUnknownResult(SessionToolInput);

const encodeDelegate = Schema.encodeSync(DelegateInput);

const encodeSession = Schema.encodeSync(SessionToolInput);

/** `wait: Expected a value between 0 and 45`: the first issue, naming its field. */
const inputFinding = (tool: string, error: Schema.SchemaError) => {
  const [first = "", ...rest] = error.message.split("\n");
  const field = /at \["([^"]+)"\]/.exec(rest.join("\n"))?.[1];

  if (first === "Expected no excess property" && tool === "session" && field === "reply")
    return finding(
      "E-INPUT",
      "reply: session reads only; reply is not an input",
      'Send more work with delegate {session, prompt: "…"}.'
    );

  if (first === "Expected no excess property")
    return finding(
      "E-INPUT",
      `${field ?? "input"}: not an input of ${tool}`,
      "Leave it out; the tool's input schema lists every field."
    );

  return finding(
    "E-INPUT",
    field === undefined ? first : `${field}: ${first}`,
    "Correct that field and call again."
  );
};

/** A Host for a call, with its summary when finding it took one. */
interface Target {
  readonly row: HostLinkRow;
  readonly summary: RemoteHostSummary | null;
}

const names = (rows: ReadonlyArray<HostLinkRow>) => rows.map((r) => r.name).join(", ");

const agent = (code: string, message: string, fix: string): Fixable => ({
  finding: finding(code, message, fix),
  by: "agent",
});

const NO_HOST: Fixable = {
  finding: finding(
    "E-HOST-UNKNOWN",
    "No host allows remote agents yet",
    "The user turns it on in the Polaris Desktop App: Settings › Remote Access › Remote agents."
  ),
  by: "user",
};

/** The named Host, or the only one; a finding when that can't be decided. */
const pickHost = (rows: ReadonlyArray<HostLinkRow>, host: string | undefined) => {
  if (rows.length === 0) return NO_HOST;

  if (host !== undefined)
    return (
      rows.find((row) => row.name.toLowerCase() === host.toLowerCase()) ??
      agent(
        "E-HOST-UNKNOWN",
        `No host is called "${host}". Yours: ${names(rows)}`,
        "Pass one of those names, or call hosts."
      )
    );

  return rows.length === 1
    ? rows[0]!
    : agent(
        "E-HOST-NEEDED",
        `You have ${rows.length} hosts: ${names(rows)}`,
        "Pass host with one of those names."
      );
};

/**
 * The legacy `session {session, reply}` a Host before `REMOTE_MORE_WORK` takes for more work.
 * Deprecated: remove with the Hosts that need it (ENG-1241).
 */
const legacyReply = (input: DelegateInput & { readonly session: string }): Schema.Json => {
  const { session, prompt: reply, requestId } = input;

  return requestId === undefined ? { session, reply } : { session, reply, requestId };
};

/** `rpi did not answer (offline)`: why a Host's summary is missing from a search. */
const silence = (view: HostView) =>
  view.answer.ok
    ? ""
    : `${view.name} did not answer (${view.answer.finding.code === "E-HOST-OFFLINE" ? "offline" : view.answer.finding.code})`;

/** Whether a summary lists the session `name` takes (README: `session`'s `session` input). */
const lists = (summary: RemoteHostSummary, name: string) => {
  const wanted = name.toLowerCase();

  return summary.sessions.some(
    (s) =>
      s.title === name ||
      s.name.toLowerCase() === wanted ||
      (wanted.length >= 6 && s.name.toLowerCase().startsWith(wanted)) ||
      (wanted.length > s.name.length && wanted.startsWith(s.name.toLowerCase()))
  );
};

export const remoteTools = (store: RegistryStore, calls: HostCalls) => {
  const summaries = async (call: ToolCall, rows: ReadonlyArray<HostLinkRow>) => {
    const deadline = Math.min(call.deadline, Date.now() + SUMMARY_TIMEOUT_MS);

    return Promise.all(
      rows.map(async (row): Promise<HostView & { readonly row: HostLinkRow }> => ({
        row,
        name: row.name,
        lastSeenAt: row.lastSeenAt,
        answer: await calls.summary(call.token, row, deadline),
      }))
    );
  };

  const hosts = async (call: ToolCall): Promise<ToolResult> => {
    const views = await summaries(call, await store.list(call.personId));

    return success(hostsText(views, Date.now()), hostsStructured(views));
  };

  /** With several Hosts and none named, the online one whose summary lists the session. */
  const findSession = async (call: ToolCall, rows: ReadonlyArray<HostLinkRow>, session: string) => {
    const views = await summaries(call, rows);
    const having = views.filter((v) => v.answer.ok && lists(v.answer.value, session));

    const [only] = having;

    if (only !== undefined && having.length === 1 && only.answer.ok)
      return { row: only.row, summary: only.answer.value } satisfies Target;

    if (having.length > 1)
      return agent(
        "E-AMBIGUOUS",
        `"${session}" matches sessions on ${having.map((v) => v.name).join(", ")}`,
        "Pass the full name, and host."
      );
    const silent = views.filter((v) => !v.answer.ok);
    const asleep = silent.filter((v) => !v.answer.ok && v.answer.finding.code === "E-HOST-OFFLINE");

    return agent(
      "E-SESSION-UNKNOWN",
      [`No session matches "${session}" on ${names(rows)}`, ...silent.map(silence)].join("; "),
      [
        "Pass a name hosts lists, and host; a prefix needs 6 or more characters.",
        ...asleep.map((v) => `If it is on ${v.name}, ask the user to wake it.`),
      ].join(" ")
    );
  };

  /** The Host for a call that names a session: `host`, the only one, or whichever lists it. */
  const hostFor = async (
    call: ToolCall,
    host: string | undefined,
    session: string
  ): Promise<Target | Fixable> => {
    const rows = await store.list(call.personId);

    if (host === undefined && rows.length > 1) return findSession(call, rows, session);
    const row = pickHost(rows, host);

    return "hostId" in row ? { row, summary: null } : row;
  };

  /** Runs `tool` on the Host with the decoded input, never the caller's raw arguments. */
  const forward = async (
    call: ToolCall,
    row: HostLinkRow,
    tool: string,
    input: Schema.Json,
    wait: number
  ): Promise<ToolResult> => {
    call.facts.hostId = row.hostId;

    const deadline = Math.min(
      call.deadline,
      Date.now() + DIAL_BUDGET_MS + RPC_TIMEOUT_MS + wait * 1000
    );

    const answer = await calls.call(call.token, row, tool, input, deadline);

    return answer.ok ? fromHost(row.name, answer.value) : failed(answer);
  };

  /** More work for a session: the new shape where the Host takes it, else the legacy reply. */
  const moreWork = async (
    call: ToolCall,
    input: DelegateInput & { readonly session: string }
  ): Promise<ToolResult> => {
    const target = await hostFor(call, input.host, input.session);

    if (!("row" in target)) return failed(target);
    const deadline = Math.min(call.deadline, Date.now() + SUMMARY_TIMEOUT_MS);

    const summary =
      target.summary === null
        ? await calls.summary(call.token, target.row, deadline)
        : ({ ok: true, value: target.summary } as const);

    if (!summary.ok) return failed(summary);

    if (summary.value.capabilities?.includes(REMOTE_MORE_WORK) === true)
      return forward(call, target.row, "delegate", encodeDelegate(input), 0);

    return forward(call, target.row, "session", legacyReply(input), 0);
  };

  const delegate = async (call: ToolCall): Promise<ToolResult> => {
    const decoded = decodeDelegate(call.args, strict);

    if (Result.isFailure(decoded)) return failure([inputFinding("delegate", decoded.failure)]);
    const input = decoded.success;
    call.facts.requestId = input.requestId !== undefined;

    if (input.session !== undefined) return moreWork(call, { ...input, session: input.session });
    const row = pickHost(await store.list(call.personId), input.host);

    return "hostId" in row ? forward(call, row, "delegate", encodeDelegate(input), 0) : failed(row);
  };

  const session = async (call: ToolCall): Promise<ToolResult> => {
    const decoded = decodeSession(call.args, strict);

    if (Result.isFailure(decoded)) return failure([inputFinding("session", decoded.failure)]);
    const input = decoded.success;
    const wait = input.wait ?? 0;
    call.facts.wait = wait;
    const target = await hostFor(call, input.host, input.session);

    return "row" in target
      ? forward(call, target.row, "session", encodeSession(input), wait)
      : failed(target);
  };

  /** Runs the named tool; an unknown name is a finding. */
  return (call: ToolCall): Promise<ToolResult> => {
    if (call.name === "hosts") return hosts(call);

    if (call.name === "delegate") return delegate(call);

    if (call.name === "session") return session(call);

    return Promise.resolve(
      failure([
        finding("E-INPUT", `there is no tool "${call.name}"`, "Call hosts, delegate or session."),
      ])
    );
  };
};
