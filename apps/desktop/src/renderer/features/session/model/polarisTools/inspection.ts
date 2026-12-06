/**
 * The rows of the tools that read or change things around a session: the Logbook, the Daemon's
 * logs, settings, docs, origins, profiles, Requests, imports, and `session_control`'s start, send, stop.
 */
import { Match, Predicate, type Schema } from "effect";
import { row } from "./data.ts";
import { scrubIds, sessionSegment } from "./ids.ts";
import type {
  DaemonLogsInput,
  DocsInput,
  ImportInput,
  LogbookNoteInput,
  LogbookReadInput,
  OriginsInput,
  ProfileInput,
  SendRequestInput,
  SessionsActInput,
  SettingsInput,
} from "./inputs.ts";
import type { ToolResult } from "./result.ts";
import type { Built, Segment } from "./types.ts";
import { clip, count, harnessName, quote, shortHead } from "./words.ts";

const open = (task: string | undefined) =>
  task === undefined ? [] : [{ label: `Open ${task}`, taskId: task }];

const ENTRIES = /^Entries \((\d+)\):$/;

export const logbookRead = ({ task }: typeof LogbookReadInput.Type, result: ToolResult | null) => {
  const entries = (result?.body ?? []).flatMap((line) => ENTRIES.exec(line)?.[1] ?? []);

  return {
    ...row(
      ["Reading", "Read", "read"],
      { text: task === undefined ? "every Task's Logbook" : `${task}'s Logbook` },
      [],
      entries[0] === undefined ? null : count(Number(entries[0]), "entry", "entries")
    ),
    links: open(task),
  } satisfies Built;
};

export const logbookNote = ({ task, text }: typeof LogbookNoteInput.Type): Built => ({
  head: {
    verbs: ["Noting on", "Noted on", "note on"],
    subject: { text: task === undefined ? "the Logbook" : `${task}'s Logbook` },
    detail: text === undefined ? [] : [quote(text)],
    caption: null,
  },
  well: text === undefined || text === "" ? null : { kind: "fields", text, rows: [], checks: [] },
  links: open(task),
  reply: null,
});

const tail = (result: ToolResult | null): Built["well"] => {
  const text = [result?.summary ?? "", ...(result?.body ?? [])]
    .filter((line) => !line.startsWith("Next: "))
    .join("\n")
    .trim();

  return text === "" ? null : { kind: "tail", text };
};

export const daemonLogs = (
  { lines = 50, stream = "stdout" }: typeof DaemonLogsInput.Type,
  result: ToolResult | null
): Built => ({
  ...row(["Reading the Daemon's logs", "Read the Daemon's logs", "read the Daemon's logs"], null, [
    { text: `last ${count(lines, "line")}` },
    ...(stream === "stderr" ? [{ text: "· stderr" }] : []),
  ]),
  well: tail(result),
});

export const desktopView = () =>
  row(["Looking at the Desktop App", "Looked at the Desktop App", "look at the Desktop App"], null);

const isJsonArray = (value: Schema.Json): value is Schema.JsonArray => Array.isArray(value);

const ID_KEY =
  /^(?:ws_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^[0-9a-f]{16,}$/i;

/** A setting's value in words: "Codex · gpt-6.1-sol", "on", "default", or an object's keys. */
const settingValue = (key: string | undefined, value: Schema.Json | undefined): Segment => {
  if (value === undefined || value === null) return { text: "default" };

  if (Predicate.isBoolean(value)) return { text: value ? "on" : "off" };

  if (Predicate.isString(value))
    return { text: value === "" ? "nothing" : clip(scrubIds(value), 60) };

  if (Predicate.isNumber(value)) return { text: String(value) };

  if (isJsonArray(value)) return { text: count(value.length, "item") };

  return objectWords(key ?? "", value);
};

/** A map keyed by ids, as its Workspaces by name (resolved on the Host) or a count. */
const idMap = (key: string, ids: ReadonlyArray<string>): Segment =>
  /workspace/i.test(key)
    ? { text: `${count(ids.length, "Workspace")} set`, workspaces: ids }
    : { text: `${count(ids.length, "entry", "entries")} set` };

/** An object value: its harness by name and its plain fields in order, else its keys. */
const objectWords = (key: string, value: Schema.JsonObject): Segment => {
  const entries = Object.entries(value);

  if (entries.length === 0) return { text: "nothing" };

  if (entries.some(([field]) => ID_KEY.test(field)))
    return idMap(
      key,
      entries.map(([field]) => field)
    );

  const plain = entries.flatMap(([field, item]) => {
    if (field === "harness" && Predicate.isString(item)) return [harnessName(item)];

    return Predicate.isString(item) || Predicate.isNumber(item) ? [String(item)] : [];
  });

  const words =
    plain.length === entries.length
      ? plain.join(" · ")
      : `${entries.map(([field]) => field).join(", ")} set`;

  return { text: clip(scrubIds(words), 60) };
};

export const settings = ({ verb = "list", key, value: set }: typeof SettingsInput.Type) => {
  const subject = key === undefined ? null : { text: key, mono: true };

  if (verb === "set")
    return row(["Setting", "Set", "set"], subject, [{ text: "to" }, settingValue(key, set)]);

  if (verb === "get")
    return row(["Reading the setting", "Read the setting", "read the setting"], subject);

  if (verb === "describe")
    return row(
      ["Describing the setting", "Described the setting", "describe the setting"],
      subject
    );

  return row(["Listing settings", "Listed settings", "list settings"], null);
};

export const docs = ({ question, page }: typeof DocsInput.Type) =>
  page === undefined
    ? row(
        ["Searching the docs for", "Searched the docs for", "search the docs for"],
        question === undefined ? null : quote(question)
      )
    : row(["Reading the docs on", "Read the docs on", "read the docs on"], {
        text: page,
        mono: true,
      });

const ORIGIN_SESSION = /^- "/;

export const origins = (
  { path, lines, commit }: typeof OriginsInput.Type,
  result: ToolResult | null
) => {
  const sessions = (result?.body ?? []).filter((line) => ORIGIN_SESSION.test(line)).length;

  const subject: Segment | null =
    commit === undefined
      ? path === undefined
        ? null
        : { text: lines === undefined ? path : `${path}:${lines}`, mono: true }
      : { text: shortHead(commit), mono: true };

  return row(
    ["Finding who wrote", "Found who wrote", "find who wrote"],
    subject,
    [],
    result === null ? null : count(sessions, "session")
  );
};

const STATUS = /^(recording|completed|failed) · (\w+)(?: · ([^·]+?))? · profile /;

export const profile = (
  { command, process, attach }: typeof ProfileInput.Type,
  result: ToolResult | null
) => {
  const subject: Segment | null =
    command !== undefined
      ? { text: clip(command.join(" "), 60), mono: true }
      : Predicate.isNumber(process ?? attach)
        ? { text: `process ${process ?? attach}` }
        : null;

  const status = STATUS.exec(result?.summary ?? "");

  return row(
    ["Profiling", "Profiled", "profile"],
    subject,
    [],
    status === null ? null : [status[2], status[3] ?? status[1]].join(" · ")
  );
};

const HTTP = /^HTTP (\d+)(?: ([^·]+?))? · (\d+) ms/;

export const sendRequest = (
  { method, url, file, name }: typeof SendRequestInput.Type,
  result: ToolResult | null
) => {
  const summary = result?.summary ?? "";
  const http = HTTP.exec(summary);

  const subject: Segment | null =
    url !== undefined
      ? { text: `${method ?? "GET"} ${url}`, mono: true }
      : name === undefined
        ? null
        : { text: name };

  const caption =
    http !== null
      ? `${http[1]}${http[2] === undefined ? "" : ` ${http[2]}`} · ${http[3]} ms`
      : summary.startsWith("Waiting for the user")
        ? "waiting for your approval"
        : null;

  return row(
    ["Sending", "Sent", "send"],
    subject,
    file === undefined || url !== undefined ? [] : [{ text: `in ${file}`, mono: true }],
    caption
  );
};

const IMPORTED = /: (\d+) new, (\d+) found again/;

export const vulnerabilitiesImport = (
  { path }: typeof ImportInput.Type,
  result: ToolResult | null
) => {
  const summary = result?.summary ?? "";
  const imported = IMPORTED.exec(summary);

  const caption =
    imported !== null
      ? `${imported[1]} new · ${imported[2]} found again`
      : summary.startsWith("This report was imported before")
        ? "imported before"
        : null;

  return row(
    ["Importing findings from", "Imported findings from", "import findings from"],
    path === undefined ? null : { text: path, mono: true },
    [],
    caption
  );
};

const ACCEPTED = /^Session (\S+?)[:\s]/;

/** `session_control` start, send or stop: the session by its title, opened from the foot. */
export const sessionAction = (
  { verb, sessionId, prompt }: typeof SessionsActInput.Type,
  result: ToolResult | null
): Built => {
  const id = ACCEPTED.exec(result?.summary ?? "")?.[1] ?? sessionId;
  const said = prompt === undefined ? [] : [quote(prompt)];
  const sessions = id === undefined ? [] : [{ id, title: null }];

  const target = id === undefined ? null : sessionSegment(id);

  const built = Match.value(verb).pipe(
    Match.when("start", () =>
      row(["Starting a session", "Started a session", "start a session"], null, said)
    ),
    Match.when("send", () => row(["Sending to", "Sent to", "send to"], target, said)),
    Match.orElse(() => row(["Stopping", "Stopped", "stop"], target))
  );

  return { ...built, sessions };
};
