/**
 * The Remote catalog's tools (README: The Remote catalog). `hosts` asks every registered Host
 * at once; `delegate` and `session` resolve `host` here and run on that Host unchanged.
 */
import { DelegateInput, SessionToolInput, type RemoteHostSummary } from "@polaris/protocol";
import { Result, Schema } from "effect";
import type { HostLinkRow } from "../db/schema.ts";
import type { RegistryStore } from "../registry/store.ts";
import type { HostCalls } from "./hostCalls.ts";
import { RPC_TIMEOUT_MS } from "./hostCalls.ts";
import { type HostView, hostsStructured, hostsText } from "./hostsText.ts";
import { failure, finding, fromHost, success, type ToolResult } from "./result.ts";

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

const decodeDelegate = Schema.decodeUnknownResult(DelegateInput);

const decodeSession = Schema.decodeUnknownResult(SessionToolInput);

/** `wait: Expected a value between 0 and 45`: the first issue, naming its field. */
const inputFinding = (error: Schema.SchemaError) => {
  const [first = "", ...rest] = error.message.split("\n");
  const field = /at \["([^"]+)"\]/.exec(rest.join("\n"))?.[1];

  return finding(
    "E-INPUT",
    field === undefined ? first : `${field}: ${first}`,
    "Correct that field and call again."
  );
};

const names = (rows: ReadonlyArray<HostLinkRow>) => rows.map((r) => r.name).join(", ");

const NO_HOST = finding(
  "E-HOST-UNKNOWN",
  "No host allows remote agents yet",
  "The user turns it on in the Polaris Desktop App: Settings › Remote Access › Remote agents."
);

/** The named Host, or the only one; a finding when that can't be decided. */
const pickHost = (rows: ReadonlyArray<HostLinkRow>, host: string | undefined) => {
  if (rows.length === 0) return NO_HOST;

  if (host !== undefined)
    return (
      rows.find((row) => row.name.toLowerCase() === host.toLowerCase()) ??
      finding(
        "E-HOST-UNKNOWN",
        `No host is called "${host}". Yours: ${names(rows)}`,
        "Pass one of those names, or call hosts."
      )
    );

  return rows.length === 1
    ? rows[0]!
    : finding(
        "E-HOST-NEEDED",
        `You have ${rows.length} hosts: ${names(rows)}`,
        "Pass host with one of those names."
      );
};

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
    const having = (await summaries(call, rows)).filter(
      (v) => v.answer.ok && lists(v.answer.value, session)
    );

    if (having.length === 1) return having[0]!.row;

    return having.length === 0
      ? finding(
          "E-SESSION-UNKNOWN",
          `No session matches "${session}" on ${names(rows)}`,
          "Pass a name hosts lists, and host; a prefix needs 6 or more characters."
        )
      : finding(
          "E-AMBIGUOUS",
          `"${session}" matches sessions on ${having.map((v) => v.name).join(", ")}`,
          "Pass the full name, and host."
        );
  };

  const forward = async (call: ToolCall, row: HostLinkRow, wait: number): Promise<ToolResult> => {
    call.facts.hostId = row.hostId;

    const deadline = Math.min(
      call.deadline,
      Date.now() + DIAL_BUDGET_MS + RPC_TIMEOUT_MS + wait * 1000
    );

    const answer = await calls.call(call.token, row, call.name, call.args, deadline);

    return answer.ok ? fromHost(row.name, answer.value) : failure([answer.finding]);
  };

  const delegate = async (call: ToolCall): Promise<ToolResult> => {
    const decoded = decodeDelegate(call.args);

    if (Result.isFailure(decoded)) return failure([inputFinding(decoded.failure)]);
    call.facts.requestId = decoded.success.requestId !== undefined;
    const row = pickHost(await store.list(call.personId), decoded.success.host);

    return "hostId" in row ? forward(call, row, 0) : failure([row]);
  };

  const session = async (call: ToolCall): Promise<ToolResult> => {
    const decoded = decodeSession(call.args);

    if (Result.isFailure(decoded)) return failure([inputFinding(decoded.failure)]);
    const input = decoded.success;
    call.facts.wait = input.wait ?? 0;
    call.facts.requestId = input.requestId !== undefined;
    const rows = await store.list(call.personId);

    const row =
      input.host === undefined && rows.length > 1
        ? await findSession(call, rows, input.session)
        : pickHost(rows, input.host);

    return "hostId" in row ? forward(call, row, input.wait ?? 0) : failure([row]);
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
