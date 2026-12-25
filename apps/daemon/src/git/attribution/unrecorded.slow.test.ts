/** What the owner sees while another Agent Session may have written with no record of it (V-516). */
import { afterEach, describe, expect, test } from "bun:test";
import { HEAVY_GIT_MS } from "../testing.ts";
import { SharedCheckout } from "./testing.ts";

const open: Array<SharedCheckout> = [];

afterEach(async () => {
  for (const checkout of open.splice(0)) await checkout.close();
});

const repository = async () => {
  const checkout = await SharedCheckout.make({ "src/pears.ts": "pear 1\npear 2\npear 3\n" });
  open.push(checkout);

  return checkout;
};

/** Two sessions at work in one checkout, both Turns started. */
const two = async () => {
  const checkout = await repository();
  const mine = await (await checkout.session("Prune the pears")).start();
  const theirs = await (await checkout.session("Water the plums")).start();

  return { checkout, mine, theirs };
};

const it = (name: string, run: () => Promise<void>) => test(name, run, HEAVY_GIT_MS);

describe("another session's writes that leave no record", () => {
  it("what one may have written during this session's command is marked", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(() =>
      theirs.blindCommand(() => checkout.write("src/private.ts", "secret plan\n"))
    );
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toEqual({
      files: { "src/private.ts": ["+secret plan"] },
      marked: { "src/private.ts": ["Water the plums"] },
      others: {},
    });
  });

  it("what another's running command may have written is marked until its Turn is recorded", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    let record = async () => {};

    await mine.command(() => {
      record = theirs.creating("src/plums.md", "secret plan\n");
      checkout.write("built.js", "built\n");
    });
    await mine.end();
    const marked = ["Water the plums"];

    expect((await mine.panel()).marked).toEqual({ "built.js": marked, "src/plums.md": marked });

    await record();
    await theirs.end();
    const settled = await mine.panel();
    expect(settled.marked).toEqual({});
    expect(Object.keys(settled.files)).toEqual(["built.js", "src/pears.ts"]);
    expect(settled.others).toEqual({ "src/plums.md": marked });
  });

  it("so is what a Harness Subagent that outlived the other's Turn may have written", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.subagent();
    await theirs.end();
    await mine.command(() => checkout.write("src/plums.md", "secret plan\n"));
    await mine.end();

    expect((await mine.panel()).marked).toEqual({ "src/plums.md": ["Water the plums"] });
  });

  it("a Turn that started after this session's command hides nothing of it", async () => {
    const checkout = await repository();
    const mine = await (await checkout.session("Prune the pears")).start();
    const theirs = await checkout.session("Water the plums");
    await mine.command(() => checkout.write("built.js", "built\n"));
    await mine.say();
    await theirs.start();
    await mine.end();

    expect((await mine.panel()).marked).toEqual({});
  });

  it("a command that ran at another time is this session's alone", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.blindCommand(() => {});
    await theirs.say();
    await mine.command(() => checkout.write("built.js", "built\n"));
    await mine.say();
    await theirs.blindCommand(() => {});
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toEqual({
      files: { "built.js": ["+built"] },
      marked: {},
      others: {},
    });
  });
});
