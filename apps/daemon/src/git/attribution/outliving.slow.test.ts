/** What a Teammate reads of what another session's ended Turn left at work here (ADR 0153). */
import { afterEach, describe, expect, test } from "bun:test";
import { WorkspaceId } from "@polaris/protocol";
import { HEAVY_GIT_MS } from "../testing.ts";
import { SharedCheckout, type SharedSession, TEAMMATE } from "./testing.ts";

const open: Array<SharedCheckout> = [];

afterEach(async () => {
  for (const checkout of open.splice(0)) await checkout.close();
});

const repository = async () => {
  const checkout = await SharedCheckout.make({ "src/pears.ts": "pear 1\npear 2\npear 3\n" });
  open.push(checkout);

  return checkout;
};

const SCOPES = ["turn", "session"] as const;

const PLACES = ["here", "elsewhere"] as const;

const read = async (session: SharedSession, scope: (typeof SCOPES)[number]) => {
  const { answer, text } = await session.diff(scope, true, TEAMMATE);

  return { files: answer.fileIndex.map(({ path }) => path), text };
};

/** This session's Turn, then another's alone, which `leaves` something; its writer is answered. */
const between = async (
  place: (typeof PLACES)[number],
  leaves: (theirs: SharedSession) => Promise<(line: string) => Promise<void>>
) => {
  const checkout = await repository();
  const cwd = place === "here" ? checkout.root : (await repository()).root;
  const mine = await checkout.session("Prune the pears");
  const theirs = await checkout.session("Water the plums", { cwd });
  await mine.start();
  await mine.end();
  await theirs.start();
  const writes = await leaves(theirs);
  await theirs.end();
  await mine.start();
  await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });

  return { checkout, mine, theirs, writes };
};

const helper = async (theirs: SharedSession) => {
  const id = await theirs.subagent();
  const turn = theirs.turns.at(-1)!;

  return (text: string) => theirs.create("src/private.ts", text, id, turn);
};

const background = async (theirs: SharedSession) => {
  const { checkout } = theirs;
  await theirs.blindCommand(() => {}, { command: `(sleep 9; make ${checkout.root}/plan) &` });

  return async (text: string) => checkout.write("src/private.ts", text);
};

const LEFT = [
  ["a Harness Subagent", helper],
  ["a background command", background],
] as const;

describe.each([...PLACES])("a Turn of a session started %s that ended before", (place) => {
  test.each(
    LEFT.flatMap(([name, leaves]) => SCOPES.map((scope) => [name, scope, leaves] as const))
  )(
    "left %s: what it writes stays out of the diff of the %s",
    async (_, scope, leaves) => {
      const { mine, writes } = await between(place, leaves);
      await mine.command(() => writes("secret plan\n"));
      await mine.end();

      const { files, text } = await read(mine, scope);
      expect(text).not.toContain("secret plan");
      expect(files).toEqual(["src/pears.ts"]);
    },
    HEAVY_GIT_MS
  );
});

test(
  "a background command its Harness reported ended hides no file this session makes later",
  async () => {
    const task = "task-1";

    const { mine, theirs } = await between("here", async (session) => {
      await session.blindCommand(() => {}, { backgroundTaskId: task });

      return async () => {};
    });

    await mine.command(() => mine.checkout.write("src/early.ts", "early\n"));
    await theirs.start({ ended: [task] });
    await theirs.end();
    await mine.end();
    await mine.start();
    await mine.command(() => mine.checkout.write("src/late.ts", "late\n"));
    await mine.end();

    expect((await read(mine, "turn")).files).toEqual(["src/late.ts"]);
    expect((await read(mine, "session")).files).toEqual(["src/pears.ts"]);
  },
  HEAVY_GIT_MS
);

test(
  "a Subagent's item recorded once its Turn was read is weighed too",
  async () => {
    const { checkout, mine, writes } = await between("elsewhere", helper);
    await mine.command(() => checkout.write("src/plums.ts", "plums\n"));
    await mine.end();
    expect((await read(mine, "turn")).files).toEqual(["src/pears.ts", "src/plums.ts"]);

    await mine.start();
    await mine.command(() => writes("secret plan\n"));
    await mine.end();
    const { files, text } = await read(mine, "turn");
    expect(text).not.toContain("secret plan");
    expect(files).toEqual([]);
  },
  HEAVY_GIT_MS
);

describe.each(["src", "elsewhere"])(
  "another session (%s) whose Workspace was removed since",
  (at) => {
    test(
      "keeps its work out of a Teammate's diff",
      async () => {
        const checkout = await repository();
        const cwd = at === "src" ? `${checkout.root}/src` : (await repository()).root;
        const workspace = await checkout.workspace(WorkspaceId.make("w-removed"), cwd);
        const mine = await (await checkout.session("Prune the pears")).start();
        const theirs = await (await checkout.session("Water", { cwd, workspace })).start();
        const agent = await theirs.subagent();
        const [asked] = theirs.turns;
        await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
        await mine.command(() => theirs.create("src/private.ts", "secret plan\n"));
        await theirs.end();
        await mine.end();
        await mine.start();
        await mine.command(() => theirs.create("src/later.ts", "secret later\n", agent, asked));
        await mine.end();
        const before = await read(mine, "session");
        await checkout.removeWorkspace(workspace);

        expect(before.files).toEqual(["src/pears.ts"]);
        expect(await read(mine, "session")).toEqual(before);
        expect((await read(mine, "turn")).files).toEqual([]);
      },
      HEAVY_GIT_MS
    );
  }
);
