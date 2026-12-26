/** What a Teammate reads once another session's files moved, wherever it started (V-518). */
import { afterEach, describe, expect, test } from "bun:test";
import { HEAVY_GIT_MS } from "../testing.ts";
import { SharedCheckout, type SharedSession, TEAMMATE } from "./testing.ts";

const open: Array<SharedCheckout> = [];

afterEach(async () => {
  for (const checkout of open.splice(0)) await checkout.close();
});

const it = (name: string, run: () => Promise<void>) => test(name, run, HEAVY_GIT_MS);

const repository = async () => {
  const checkout = await SharedCheckout.make({ "src/pears.ts": "pear 1\npear 2\npear 3\n" });
  open.push(checkout);

  return checkout;
};

/** The shared session at work, and one that started in another repository. */
const outside = async () => {
  const checkout = await repository();
  const away = await checkout.session("Away", { cwd: (await repository()).root });
  const mine = await (await checkout.session("Prune the pears")).start();
  await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });

  return { checkout, mine, away };
};

const read = async (session: SharedSession, scope: "turn" | "session" = "turn") => {
  const { answer, text } = await session.diff(scope, true, TEAMMATE);

  return { files: answer.fileIndex.map(({ path }) => path), other: answer.otherChanges, text };
};

/** Only this session's own edit is there, and `more` files are counted as left out. */
const expectOwnOnly = async (session: SharedSession, more: number) => {
  const { files, other, text } = await read(session);

  expect(text).not.toContain("secret plan");
  expect({ files, other }).toEqual({ files: ["src/pears.ts"], other: { files: [], more } });
};

describe("another session that wrote here", () => {
  it("while its Turn is open, a write not recorded yet stays out though its earlier file is gone", async () => {
    const { checkout, mine, away } = await outside();
    await away.start();
    await away.create("scratch.tmp", "scratch\n");
    checkout.remove("scratch.tmp");
    await mine.command(() => {
      away.creating("src/private.ts", "secret plan\n");
    });
    await mine.end();

    await expectOwnOnly(mine, 1);
  });

  it("a file it made that this session's command moved stays out", async () => {
    const { checkout, mine, away } = await outside();
    await away.start();
    await away.create("plan.tmp", "secret plan\n");
    await mine.command(() => checkout.move("plan.tmp", "notes.md"));
    await mine.end();
    await away.end();

    await expectOwnOnly(mine, 1);
  });

  it("so does one moved by a command that left no record", async () => {
    const { checkout, mine, away } = await outside();
    await away.start();
    await away.create("plan.tmp", "secret plan\n");
    await mine.blindCommand(() => checkout.move("plan.tmp", "notes.md"));
    await mine.end();
    await away.end();

    await expectOwnOnly(mine, 1);
  });

  it("so does one another's command made, known by name alone, moved with a new file in its place", async () => {
    const checkout = await repository();
    const mine = await (await checkout.session("Prune the pears")).start();
    const theirs = await (await checkout.session("Water the plums")).start();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.command(() => checkout.write("plan.md", "secret plan\n"), { patches: false });
    await theirs.say();
    await mine.command(() => checkout.move("plan.md", "notes.md"));
    await mine.command(() => checkout.write("plan.md", "new\n"));
    await mine.end();
    await theirs.end();

    await expectOwnOnly(mine, 2);
  });

  it("so does what its Harness Subagent wrote after the Turn that started it", async () => {
    const checkout = await repository();
    const away = await checkout.session("Away", { cwd: (await repository()).root });
    await away.start();
    const helper = await away.subagent();
    const earlier = away.turns.at(-1)!;
    await away.end();
    const mine = await (await checkout.session("Prune the pears")).start();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await away.start();
    await mine.command(() => away.create("src/private.ts", "secret plan\n", helper, earlier));
    await mine.end();
    await away.end();

    await expectOwnOnly(mine, 1);
  });

  it("the owner's diff is what it was", async () => {
    const { checkout, mine, away } = await outside();
    await away.start();
    await away.create("plan.tmp", "their plan\n");
    await mine.command(() => checkout.move("plan.tmp", "notes.md"));
    await mine.end();

    const [now, before] = [await mine.diff(), await mine.diff("turn", false)];
    expect(now.text).toBe(before.text);
    expect(now.panel.others).toBeNull();
  });
});
