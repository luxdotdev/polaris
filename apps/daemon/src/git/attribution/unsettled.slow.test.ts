/**
 * What a Teammate reads while another session's last write may never be recorded (ADR 0153): its
 * agent was cut short, or it left one at work in a Turn that overlapped. Over real git.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { WorkspaceId } from "@polaris/protocol";
import { HEAVY_GIT_MS } from "../testing.ts";
import { SharedCheckout, type SharedSession, TEAMMATE } from "./testing.ts";

const open: Array<SharedCheckout> = [];

afterEach(async () => {
  for (const checkout of open.splice(0)) await checkout.close();
});

const repository = async (name?: string) => {
  const checkout = await SharedCheckout.make({ "src/pears.ts": "pear 1\npear 2\n" }, name);
  open.push(checkout);

  return checkout;
};

const SCOPES = ["turn", "session"] as const;

const read = async (session: SharedSession, scope: (typeof SCOPES)[number]) => {
  const { answer, text } = await session.diff(scope, true, TEAMMATE);

  return { files: answer.fileIndex.map(({ path }) => path), text };
};

const REMOVED = WorkspaceId.make("w-theirs");

/** Two sessions, the other's in a Workspace of its own; `elsewhere`, in another repository. */
const pair = async (elsewhere: boolean, name?: string) => {
  const checkout = await repository(name);
  const cwd = elsewhere ? (await repository()).root : checkout.root;
  const workspace = await checkout.workspace(REMOVED, cwd);
  const mine = await checkout.session("Prune the pears");
  const theirs = await checkout.session("Water the plums", { cwd, workspace });

  return { checkout, mine, theirs };
};

/** A Turn of the other's that wrote here, and one of this session's after it. */
const wroteBefore = async (elsewhere: boolean) => {
  const both = await pair(elsewhere);
  const { checkout, mine, theirs } = both;
  await theirs.start();
  await theirs.create("scratch.md", "scratch\n");
  await theirs.end();
  checkout.remove("scratch.md");
  await (await mine.start()).end();
  await mine.start();
  await mine.edit("src/pears.ts", { from: "pear 2", to: "pear two" });

  return both;
};

const LEAVES = [
  ["a Harness Subagent", async (theirs: SharedSession) => void (await theirs.subagent())],
  [
    "a background command",
    (theirs: SharedSession) => theirs.blindCommand(() => {}, { command: "(sleep 9; make) &" }),
  ],
] as const;

describe.each([...LEAVES])("an outside session known here, whose Turn left %s", (_, leaves) => {
  test(
    "and ended while this session's was open, still counts",
    async () => {
      const { checkout, mine, theirs } = await wroteBefore(true);
      await theirs.start();
      await leaves(theirs);
      await theirs.end();
      await mine.command(() => checkout.write("src/theirs.ts", "plum\n"));
      await mine.end();

      for (const scope of SCOPES) expect((await read(mine, scope)).files).toEqual(["src/pears.ts"]);
    },
    HEAVY_GIT_MS
  );
});

const CUT = [
  ["was interrupted", ({ theirs }: Pair, id: Agent) => theirs.endSubagent(id, "interrupted")],
  [
    "was interrupted and its Workspace removed",
    async ({ checkout, theirs }: Pair, id: Agent) => {
      await theirs.endSubagent(id, "interrupted");
      await checkout.removeWorkspace(REMOVED);
    },
  ],
  [
    "never ended before its Workspace was removed",
    ({ checkout }: Pair) => checkout.removeWorkspace(REMOVED),
  ],
] as const;

type Pair = Awaited<ReturnType<typeof pair>>;

type Agent = Awaited<ReturnType<SharedSession["subagent"]>>;

const PLACES = ["here", "elsewhere"] as const;

describe.each([...PLACES])("a Subagent of a session started %s", (place) => {
  const away = place === "elsewhere";

  test.each([...CUT])(
    "that %s may have written what no item says",
    async (_, cut) => {
      const both = await wroteBefore(away);
      const { checkout, mine, theirs } = both;
      await theirs.start();
      const agent = await theirs.subagent();
      await theirs.end();
      await mine.command(() => checkout.write("src/theirs.ts", "plum\n"));
      await mine.end();
      await cut(both, agent);

      for (const scope of SCOPES) expect((await read(mine, scope)).files).toEqual(["src/pears.ts"]);
    },
    HEAVY_GIT_MS
  );

  test(
    "leaves out nothing of a Turn that began once it was interrupted",
    async () => {
      const { checkout, mine, theirs } = await wroteBefore(away);
      await theirs.start();
      const agent = await theirs.subagent();
      await theirs.end();
      await mine.end();
      await theirs.endSubagent(agent, "interrupted");
      await mine.start();
      await mine.command(() => checkout.write("src/mine.ts", "pear\n"));
      await mine.end();

      expect((await read(mine, "turn")).files).toEqual(["src/mine.ts"]);
    },
    HEAVY_GIT_MS
  );

  test(
    "leaves out nothing once it completed: all it did is recorded",
    async () => {
      const { checkout, mine, theirs } = await wroteBefore(away);
      await theirs.start();
      const agent = await theirs.subagent();
      await theirs.create("src/theirs.ts", "plum\n", agent);
      await theirs.end();
      await mine.command(() => checkout.write("src/mine.ts", "pear\n"));
      await theirs.endSubagent(agent);
      await mine.end();

      for (const scope of SCOPES)
        expect((await read(mine, scope)).files).toEqual(["src/mine.ts", "src/pears.ts"]);
    },
    HEAVY_GIT_MS
  );
});

test.each([...PLACES])(
  "an interrupted Turn of a session started %s may have written what no item says",
  async (place) => {
    const { checkout, mine, theirs } = await wroteBefore(place === "elsewhere");
    await theirs.start();
    await mine.command(() => checkout.write("src/theirs.ts", "plum\n"));
    await theirs.end("interrupted");
    await mine.end();
    // What it holds stays whole for the owner.
    const owner = await mine.diff("turn");

    for (const scope of SCOPES) expect((await read(mine, scope)).files).toEqual(["src/pears.ts"]);

    expect(Object.keys(owner.panel.files)).toEqual(["src/pears.ts", "src/theirs.ts"]);
    expect(owner.panel.marked).toEqual({});
  },
  HEAVY_GIT_MS
);

test(
  "an outside session never seen to write here leaves this session's files alone, cut short or not",
  async () => {
    const { checkout, mine, theirs } = await pair(true);
    await mine.start();
    await theirs.start();
    const agent = await theirs.subagent();
    await theirs.blindCommand(() => {}, { command: "(sleep 9; make) &" });
    await theirs.end("interrupted");
    await mine.command(() => checkout.write("src/mine.ts", "pear\n"));
    await theirs.endSubagent(agent, "interrupted");
    await mine.end();

    expect((await read(mine, "turn")).files).toEqual(["src/mine.ts"]);
  },
  HEAVY_GIT_MS
);

/** Windows allows neither a quote nor a backslash in a folder's name. */
const FOLDERS = process.platform === "win32" ? ["v\u00e9lo"] : ['my"app', "my\\app", "v\u00e9lo"];

test.each(FOLDERS)(
  "a removed Workspace's session wrote in a checkout whose folder is named %s",
  async (name) => {
    const { checkout, mine, theirs } = await pair(true, name);
    await mine.start();
    await theirs.start();
    await mine.command(() => theirs.create("src/theirs.ts", "plum\n"));
    await mine.command(() => checkout.write("src/mine.ts", "pear\n"));
    await theirs.end();
    await mine.end();
    expect((await read(mine, "turn")).files).toEqual(["src/mine.ts"]);

    await checkout.removeWorkspace(REMOVED);
    expect((await read(mine, "turn")).files).toEqual(["src/mine.ts"]);
  },
  HEAVY_GIT_MS
);
