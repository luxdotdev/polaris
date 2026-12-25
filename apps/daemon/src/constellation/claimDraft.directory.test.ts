/** Where each Harness's command was sent, from its own call to the receipt it backs (V-87). */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentSession,
  type DomainEvent,
  ToolCallReference,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Option, Result, Schema } from "effect";
import { CommandPlaces } from "../engine/commandPlaces.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { AcpKind } from "../harness/acp/harnesses.ts";
import { SessionUpdate } from "../harness/acp/protocol.ts";
import { newTranslator } from "../harness/acp/translate.ts";
import { toTurnItem } from "../harness/codex/mapping.ts";
import { ThreadItem } from "../harness/codex/protocol.ts";
import { toolItem } from "../harness/opencode/mapping.ts";
import { readFixture as openCodeFixture } from "../harness/opencode/testing/events.ts";
import { translatorFor } from "../harness/opencode/translate.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import {
  claudeRun,
  codes,
  completed,
  lookupReceipt,
  recorded,
  TEST_CWD,
  turn,
  withEntries,
  WORKER,
} from "./claimDraft.testing.ts";

const T = TurnId.make("t1");

let dir = "";

let worktree = "";

let elsewhere = "";

beforeEach(() => {
  dir = newTempDir("claim-directory-");
  worktree = join(dir, "worktree");
  elsewhere = join(dir, "elsewhere");
  mkdirSync(join(worktree, "pkg"), { recursive: true });
  mkdirSync(elsewhere);
});

afterEach(() => {
  removeTempDir(dir);
});

/** `elsewhere` becomes a link to the worktree. */
const repoint = () => {
  renameSync(elsewhere, `${elsewhere}-moved`);
  symlinkSync(worktree, elsewhere, "junction");
};

const decodeUpdate = Schema.decodeUnknownSync(SessionUpdate);

/** An ACP Harness's updates as the Daemon records them, with `between` run before the last. */
const acpRun = async (
  harness: AcpKind,
  updates: ReadonlyArray<object>,
  between: () => void = () => {},
  cwd = worktree
) => {
  const places = new CommandPlaces();
  const entries: Array<DomainEvent> = [turn(T, 0)];
  const events: Array<HarnessEvent> = [];

  const translator = newTranslator(cwd, {
    harness,
    fxOutput: () => "ok",
    emit: (event) => events.push(event),
    onModeChanged: () => {},
    onConfigOptions: () => {},
  });

  for (const [index, update] of updates.entries()) {
    if (index === updates.length - 1) between();
    translator.update(T, decodeUpdate(update));

    for (const event of events.splice(0)) {
      if (!HarnessEvent.$is("ItemUpdated")(event) && !HarnessEvent.$is("ItemCompleted")(event))
        continue;
      const item = await Effect.runPromise(places.located(WORKER, event.item));

      if (HarnessEvent.$is("ItemCompleted")(event)) entries.push(completed(T, item));
    }
  }

  return entries;
};

const receipt = (
  entries: ReadonlyArray<DomainEvent>,
  harness: AgentSession["harness"],
  command = "bun test",
  root = worktree
) =>
  withEntries(
    (store) => Effect.result(lookupReceipt(store, { command }, root)),
    entries,
    harness
  ).then(Result.match({ onFailure: codes, onSuccess: (ref: ToolCallReference) => ref.itemId }));

/** What a refused worker reads: why, and the way out. */
const refusalText = (entries: ReadonlyArray<DomainEvent>, harness: AgentSession["harness"]) =>
  withEntries(
    (store) => Effect.flip(lookupReceipt(store, { command: "bun test" }, worktree)),
    entries,
    harness
  ).then(({ findings }) => findings.flatMap(({ message, fix }) => [message, fix]));

type Fields = Readonly<Record<string, Schema.Json>>;

const started = (toolCallId: string, rawInput: Fields, name = "shell") => ({
  sessionUpdate: "tool_call",
  toolCallId,
  name,
  title: "bun test",
  kind: "execute",
  status: "pending",
  rawInput,
});

const ended = (toolCallId: string, fields: Fields = {}) => ({
  sessionUpdate: "tool_call_update",
  toolCallId,
  status: "completed",
  ...fields,
});

const fxResult = (cwd: string) => ({
  command_result: {
    kind: "command",
    command: "bun test",
    cwd,
    exit_code: 0,
    signal: null,
    timed_out: false,
    stdout_bytes: 0,
    stderr_bytes: 0,
    truncated: false,
    output_file: null,
  },
});

const fxStart = (cwd?: string) =>
  started("run", { action: "run", command: "bun test", ...(cwd !== undefined && { cwd }) });

const fxCollect = started("collect", { action: "interact", session_id: "shell-1" });

const REFUSED = ["E-RECEIPT-UNKNOWN"];

test("fx: a link re-pointed at the worktree while the command runs doesn't move where it ran", async () => {
  const entries = await acpRun(
    "fx",
    [fxStart(elsewhere), ended("run", fxResult(elsewhere))],
    repoint
  );

  expect(await receipt(entries, "fx")).toEqual(REFUSED);
});

test("fx: a background run keeps the directory it was launched in", async () => {
  const updates = (cwd: string) => [
    fxStart(cwd),
    ended("run"),
    fxCollect,
    ended("collect", fxResult(cwd)),
  ];

  expect(await receipt(await acpRun("fx", updates(worktree)), "fx")).toBe("collect");
  expect(await receipt(await acpRun("fx", updates(elsewhere), repoint), "fx")).toEqual(REFUSED);
});

test("fx: an end that names another directory than the start leaves where it ran unknown", async () => {
  const entries = await acpRun("fx", [fxStart(elsewhere), ended("run", fxResult(worktree))]);

  expect(await receipt(entries, "fx")).toEqual(REFUSED);
});

test("fx: the result names the directory by its resolved path, relative to nothing", async () => {
  const pkg = realpathSync.native(join(worktree, "pkg"));

  for (const given of [undefined, worktree, "pkg", join(worktree, "pkg")]) {
    const ranIn = given?.endsWith("pkg") === true ? pkg : realpathSync.native(worktree);
    const entries = await acpRun("fx", [fxStart(given), ended("run", fxResult(ranIn))]);

    expect(await receipt(entries, "fx")).toBe("run");
  }
});

test("fx: a relative directory counts under the tidied name fx ends with, in a linked checkout", async () => {
  const checkout = join(dir, "checkout");
  symlinkSync(worktree, checkout, "junction");

  const run = async (given: string, end: string) => {
    const updates = [fxStart(given), ended("run", fxResult(join(checkout, end)))];

    return receipt(await acpRun("fx", updates, () => {}, checkout), "fx");
  };

  expect(await run("./pkg", "pkg")).toBe("run");
  expect(await run("pkg/", "pkg")).toBe("run");
  expect(await run("pkg/../pkg", "pkg")).toBe("run");
  expect(await run("./pkg", "other")).toEqual(REFUSED);
});

test("a call announced without its input counts where the update that brings it says", async () => {
  const announced = { ...started("run", {}), rawInput: undefined };
  const end = ended("run", { rawOutput: { exit_code: 0 } });

  const run = async (input: Fields, between?: () => void) => {
    const update = { sessionUpdate: "tool_call_update", toolCallId: "run", rawInput: input };

    return receipt(await acpRun("copilot", [announced, update, end], between), "copilot");
  };

  expect(await run({ command: "bun test" })).toBe("run");
  expect(await run({ command: "bun test", cwd: "pkg" })).toBe("run");
  expect(await run({ command: "bun test", cwd: elsewhere })).toEqual(REFUSED);
  expect(await run({ command: "bun test", cwd: elsewhere }, repoint)).toEqual(REFUSED);

  // Input that only comes with the end says nothing of where the command started.
  const late = [announced, { ...end, rawInput: { command: "bun test" } }];
  expect(await receipt(await acpRun("copilot", late), "copilot")).toEqual(REFUSED);
});

test.each([
  ["antigravity", { CommandLine: "bun test" }, "Cwd"],
  ["muse", { command: "bun test" }, "workdir"],
  ["copilot", { command: "bun test" }, "cwd"],
] as const)(
  "%s: a call counts in the directory its input names, else the session's",
  async (harness, input, field) => {
    const run = (directory: Fields) =>
      acpRun(harness, [
        started("run", { ...input, ...directory }),
        ended("run", { rawOutput: { exit_code: 0 } }),
      ]).then((entries) => receipt(entries, harness));

    expect(await run({})).toBe("run");
    expect(await run({ [field]: "pkg" })).toBe("run");
    expect(await run({ [field]: elsewhere })).toEqual(REFUSED);
    expect(await run({ [field]: "../elsewhere" })).toEqual(REFUSED);
    expect(await run({ [field]: 7 })).toEqual(REFUSED);
    expect(await run({ cwd: worktree, workdir: elsewhere })).toEqual(REFUSED);
  }
);

test("cursor: its input never says where a command was sent, so only the command's text can", async () => {
  // As cursor-agent 2026.12.01 sent a call to a subdirectory.
  const entries = await acpRun("cursor", [
    { ...started("run", { command: "bun test" }), name: undefined, title: "`bun test`" },
    ended("run", { rawOutput: { exitCode: 0, stdout: "ok\n", stderr: "" } }),
  ]);

  expect(await receipt(entries, "cursor")).toEqual(REFUSED);

  expect(await refusalText(entries, "cursor")).toEqual([
    "Polaris can't tell which directory `bun test` ran in",
    `Rerun it as one command starting with \`cd '${worktree}' && \`, or report it as { label, text }.`,
  ]);

  const root = realpathSync.native(worktree);
  const command = `cd '${root}' && bun test`;

  const placed = (ranIn: string) =>
    completed(
      T,
      TurnItem.cases.CommandExecution.make({
        id: "placed",
        command,
        cwd: worktree,
        realCwd: null,
        ranOn: { root: ranIn, tree: null },
        output: "",
        exitCode: 0,
        status: "completed",
      })
    );

  expect(await receipt([turn(T, 0), placed(root)], "cursor", command)).toBe("placed");
  expect(await receipt([turn(T, 0), placed(elsewhere)], "cursor", command)).toEqual(REFUSED);
});

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const readFixture = (path: string, recordedAs: string): ReadonlyArray<Schema.Json> =>
  readFileSync(new URL(`../harness/${path}`, import.meta.url), "utf8")
    .replaceAll(recordedAs, JSON.stringify(worktree).slice(1, -1))
    .split("\n")
    .filter(Boolean)
    .map((line) => decodeLine(line));

const AcpFrame = Schema.Struct({
  message: Schema.Struct({ params: Schema.Struct({ update: SessionUpdate }) }),
});

const decodeAcpFrame = Schema.decodeUnknownOption(AcpFrame);

test.each([
  ["antigravity", "acp/testing/fixtures/antigravity-turn.jsonl", "/repo", "cat notes.txt"],
  [
    "fx",
    "acp/testing/fixtures/fx-ask-turn.jsonl",
    "/tmp/fx-acp-fixture/ask/repo",
    'printf "shell: "; cat notes.txt',
  ],
  [
    "fx",
    "acp/testing/fixtures/fx-auto-turn.jsonl",
    "/tmp/fx-acp-fixture/auto/repo",
    'printf "shell: "; cat notes.txt',
  ],
] as const)(
  "%s: the command of a recorded Turn (%s) verifies",
  async (harness, path, at, command) => {
    const updates = readFixture(path, at).flatMap((frame) =>
      Option.match(decodeAcpFrame(frame), {
        onNone: () => [],
        onSome: ({ message }) => [message.params.update],
      })
    );

    expect(await receipt(await acpRun(harness, updates), harness, command)).toBeString();
  }
);

const CodexFrame = Schema.Struct({
  msg: Schema.Struct({
    method: Schema.Literals(["item/started", "item/completed"]),
    params: Schema.Struct({ item: ThreadItem }),
  }),
});

const decodeCodexFrame = Schema.decodeUnknownOption(CodexFrame);

test("codex: every passing command of a recorded Turn verifies", async () => {
  const events = readFixture("codex/fixtures/slash-turns.jsonl", "/repo").flatMap((frame) =>
    Option.match(decodeCodexFrame(frame), {
      onNone: () => [],
      onSome: ({ msg }): ReadonlyArray<HarnessEvent> => {
        const item = toTurnItem(msg.params.item);

        if (item === null || !TurnItem.guards.CommandExecution(item)) return [];

        return msg.method === "item/started"
          ? [HarnessEvent.ItemUpdated({ turnId: T, item })]
          : [HarnessEvent.ItemCompleted({ turnId: T, item })];
      },
    })
  );

  const entries = [turn(T, 0), ...(await recorded(events))];

  const passing = events
    .filter(HarnessEvent.$is("ItemCompleted"))
    .flatMap(({ item }) =>
      TurnItem.guards.CommandExecution(item) && item.exitCode === 0 ? [item.command] : []
    );

  expect(passing.length).toBeGreaterThan(0);

  for (const command of passing) expect(await receipt(entries, "codex", command)).toBeString();
});

test("claude: an ordinary command verifies", async () => {
  const entries = [turn(T, 0), ...(await recorded(claudeRun("run", "bun test", "bun test")))];

  expect(await receipt(entries, "claude", "bun test", TEST_CWD)).toBe("run");
});

test("opencode: the command of a recorded Turn verifies", async () => {
  const events: Array<HarnessEvent> = [];

  const translator = translatorFor(
    worktree,
    (event) => events.push(event),
    "ses_dcc899445ffeKqh8PBVeriGYgW"
  );

  translator.beginLocalTurn({ id: T });

  for (const payload of openCodeFixture("approval-turn.jsonl")) translator.handle(payload);

  const entries = [turn(T, 0), ...(await recorded(events))];

  expect(await receipt(entries, "opencode", "echo approved-run")).toBe(
    "call_d1ac4991fe9b435f9d80b16c"
  );
});

test("opencode: a call counts in its workdir, else the session's directory", async () => {
  const run = async (workdir: Fields) => {
    const input = { command: "bun test", ...workdir };
    const base = { id: "run", name: "shell", input, output: null, metadata: {} };

    const entries = await recorded([
      HarnessEvent.ItemUpdated({
        turnId: T,
        item: toolItem({ ...base, status: "running" }, worktree),
      }),
      HarnessEvent.ItemCompleted({
        turnId: T,
        item: toolItem({ ...base, metadata: { exit: 0 }, status: "completed" }, worktree),
      }),
    ]);

    return receipt([turn(T, 0), ...entries], "opencode");
  };

  expect(await run({})).toBe("run");
  expect(await run({ workdir: "pkg" })).toBe("run");
  expect(await run({ workdir: elsewhere })).toEqual(REFUSED);
});
