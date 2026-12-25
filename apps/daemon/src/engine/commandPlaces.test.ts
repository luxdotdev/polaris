import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { commandItem, passedItem, WORKER } from "./commandCode.testing.ts";
import { CommandPlaces } from "./commandPlaces.ts";

type Command = Extract<TurnItem, { readonly _tag: "CommandExecution" }>;

let dir = "";

let a = "";

let b = "";

let places = new CommandPlaces();

beforeEach(() => {
  dir = realpathSync.native(newTempDir("command-places-"));
  a = join(dir, "a");
  b = join(dir, "b");
  mkdirSync(join(a, "deep"), { recursive: true });
  mkdirSync(b);
  places = new CommandPlaces();
});

afterEach(() => {
  removeTempDir(dir);
});

/** What a driver sends: no `realCwd`, unless it says that it doesn't know. */
const sent = (command: Command, fields: Partial<Command> = {}) => {
  const { realCwd: _known, ...item } = command;

  return TurnItem.cases.CommandExecution.make({ ...item, ...fields });
};

const locate = async (item: Command) => {
  const located = await Effect.runPromise(places.located(WORKER, item));

  return TurnItem.guards.CommandExecution(located) ? located.realCwd : undefined;
};

const start = (id: string, cwd: string, fields: Partial<Command> = {}) =>
  locate(sent(commandItem(cwd, { id }), fields));

const end = (id: string, cwd: string, fields: Partial<Command> = {}) =>
  locate(sent(passedItem(cwd, { id, ...fields })));

const link = (to: string) => {
  const at = join(dir, "link");
  symlinkSync(to, at, "junction");

  return at;
};

const repoint = (at: string, to: string) => {
  renameSync(at, `${at}-${Date.now()}`);
  symlinkSync(to, at, "junction");
};

test("an end that no start was seen for ran somewhere unknown", async () => {
  expect(await end("c1", a)).toBeNull();
});

test("a command that completes again keeps the directory it started in", async () => {
  await start("c1", a);

  expect(await end("c1", a)).toBe(a);
  expect(await end("c1", a, { output: "more" })).toBe(a);
});

test("a call whose input was still arriving counts where the whole input sends it", async () => {
  await start("c1", a);
  await start("c1", b);

  expect(await end("c1", b)).toBe(b);
});

test("a driver that says late where a call starts is believed, and not asked again", async () => {
  const at = link(a);

  expect(await start("c1", at, { realCwd: null })).toBeNull();
  expect(await start("c1", at, { realCwd: a })).toBe(a);
  repoint(at, b);
  expect(await start("c1", at, { realCwd: b })).toBe(a);
  expect(await end("c1", at, { realCwd: a })).toBe(a);
});

test("an end may name its start's directory tidied, but not through a `..` of its own", async () => {
  const at = link(a);
  await start("c1", `${at}/./deep/`);
  expect(await end("c1", join(at, "deep"))).toBe(join(a, "deep"));

  // Read as text, `<link>/..` is where the link stands; the shell goes to the parent of its target.
  const deep = join(dir, "deep-link");
  symlinkSync(join(a, "deep"), deep, "junction");
  await start("c2", dir);
  expect(await end("c2", `${deep}/..`)).toBeNull();
});

test("a row that says nothing yet leaves the directory to the next one, until the end", async () => {
  await start("c1", a, { realCwd: null });
  expect(await start("c1", a)).toBe(a);
  expect(await end("c1", a)).toBe(a);

  await start("c2", a, { realCwd: null });
  expect(await end("c2", a)).toBeNull();
  expect(await start("c2", a)).toBeNull();
});

test("a directory that couldn't be resolved as it was said isn't resolved later", async () => {
  const at = join(dir, "link");
  expect(await start("c1", at)).toBeNull();
  link(a);
  expect(await start("c1", at)).toBeNull();
});

test("a `..` after a link could mean two directories, so it is unknown; a plain one isn't", async () => {
  const at = link(join(a, "deep"));

  // Windows drops the `..` with the name before it, so there only one directory is meant.
  expect(await start("c1", `${at}/..`)).toBe(process.platform === "win32" ? dir : null);
  expect(await start("c2", `${join(a, "deep")}/..`)).toBe(a);
});

test("two launches of one command from a link that moved between them leave both unknown", async () => {
  const at = link(a);
  const launched = { processFinished: false };
  await start("c1", at);
  await end("c1", at, launched);
  repoint(at, b);
  await start("c2", at);
  await end("c2", at, launched);

  for (const id of ["c3", "c4"])
    expect(await end(id, at, { backgroundTaskId: `shell-${id}` })).toBeNull();
});

test("two launches of one command from two directories are told apart by the end's", async () => {
  for (const [id, cwd] of [
    ["c1", a],
    ["c2", b],
  ] as const) {
    await start(id, cwd);
    await end(id, cwd, { processFinished: false });
  }

  expect(await end("c3", b, { backgroundTaskId: "shell-2" })).toBe(b);
  expect(await end("c4", b, { backgroundTaskId: "shell-3" })).toBeNull();
  expect(await end("c5", a, { backgroundTaskId: "shell-1" })).toBe(a);
});
