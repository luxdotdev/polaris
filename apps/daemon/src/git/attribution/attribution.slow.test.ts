/** Agent Sessions interleaving in one real checkout, read through `git.diff` (ADR 0153). */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Actor, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- a fake channel for tests, not a service of the Daemon.
import { makeFakeBlobChannel } from "../../files/testing.ts";
import { RequestShare } from "../../shares/connection.ts";
import { EventStore } from "../../store/EventStore.ts";
import { DiffSpec } from "../diff.ts";
import { gitText } from "../git.ts";
import { handleGitDiff } from "../GitRpcs.ts";
import { HEAVY_GIT_MS, removeTempDir, tempDir } from "../testing.ts";
import { attributeTurns } from "./index.ts";
import { SharedCheckout, type SharedSession } from "./testing.ts";

const open: Array<SharedCheckout> = [];

const dirs: Array<string> = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);

  for (const checkout of open.splice(0)) await checkout.close();
});

const lines = (name: string, count = 20) =>
  Array.from({ length: count }, (_, at) => `${name} ${at + 1}\n`).join("");

const FILES = {
  "src/pears.ts": lines("pear"),
  "src/plums.ts": lines("plum"),
  "src/shared.ts": lines("shared"),
  "old.ts": lines("old"),
};

/** What the Share gate puts on a Teammate's request it let through. */
const TEAMMATE = {
  actor: Actor.cases.Client.make({}),
  grant: ["read"],
  role: "commenter",
} satisfies RequestShare["Service"];

const move = (checkout: SharedCheckout, from: string, to: string) => {
  checkout.write(to, checkout.read(from));
  checkout.remove(from);
};

/** Two sessions at work in one checkout, both Turns started. */
const two = async (cwd?: (root: string) => string) => {
  const checkout = await SharedCheckout.make(FILES);
  open.push(checkout);

  const mine = await checkout.session("Prune the pears");

  const theirs = await checkout.session(
    "Water the plums",
    cwd === undefined ? {} : { cwd: cwd(checkout.root) }
  );

  await mine.start();
  await theirs.start();

  return { checkout, mine, theirs };
};

const it = (name: string, run: () => Promise<void>) => test(name, run, HEAVY_GIT_MS);

describe("two sessions in one checkout", () => {
  it("file tools: each Turn shows its own files, and lists the other's by its title", async () => {
    const { mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.create("new-pear.ts", "fresh\n");
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toEqual({
      files: { "new-pear.ts": ["+fresh"], "src/pears.ts": ["-pear 3", "+pear three"] },
      marked: {},
      others: { "src/plums.ts": ["Water the plums"] },
    });
    expect(await theirs.panel()).toEqual({
      files: { "src/plums.ts": ["-plum 4", "+plum four"] },
      marked: {},
      others: { "new-pear.ts": ["Prune the pears"], "src/pears.ts": ["Prune the pears"] },
    });
  });

  it("the file count is what is shown", async () => {
    const { mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.end();

    expect((await mine.diff()).answer.files).toBe(1);
  });

  it("a shell command: the other's file-tool edit while it ran stays the other's", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(async () => {
      checkout.write("src/pears.ts", checkout.read("src/pears.ts").replace("pear 3", "pear three"));
      await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    });
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toMatchObject({
      files: { "src/pears.ts": ["-pear 3", "+pear three"] },
      marked: {},
      others: { "src/plums.ts": ["Water the plums"] },
    });
  });

  it("two commands at once that both saw a change: shown in both, marked with the other", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(() =>
      theirs.command(() => checkout.write("src/plums.ts", lines("plum", 10)))
    );
    await mine.end();
    await theirs.end();

    expect((await mine.panel()).marked).toEqual({ "src/plums.ts": ["Water the plums"] });
    expect((await theirs.panel()).marked).toEqual({ "src/plums.ts": ["Prune the pears"] });
  });

  it("one file, lines apart: each shows only its own edits", async () => {
    const { mine, theirs } = await two();
    await mine.edit("src/shared.ts", { from: "shared 3\n", to: "mine\nmine too\n" });
    await theirs.edit("src/shared.ts", { from: "shared 15\n", to: "theirs\n" });
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toEqual({
      files: { "src/shared.ts": ["-shared 3", "+mine", "+mine too"] },
      marked: {},
      others: {},
    });
    expect((await theirs.panel()).files).toEqual({ "src/shared.ts": ["-shared 15", "+theirs"] });
  });

  it("one file, its lines numbered as the file has them, though the other's are left out", async () => {
    const { mine, theirs } = await two();
    await theirs.edit("src/shared.ts", { from: "shared 2\n", to: "a\nb\nc\nd\n" });
    await mine.edit("src/shared.ts", { from: "shared 15\n", to: "mine\n" });
    await mine.end();

    expect((await mine.diff()).text).toContain("@@ -15,7 +15,7 @@");
  });

  it("one line both changed: the whole file, marked with the other's title", async () => {
    const { mine, theirs } = await two();
    await theirs.edit("src/shared.ts", { from: "shared 3\n", to: "theirs\n" });
    await mine.edit("src/shared.ts", { from: "theirs\nshared 4\n", to: "theirs and mine\n" });
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toEqual({
      files: { "src/shared.ts": ["-shared 3", "-shared 4", "+theirs and mine"] },
      marked: { "src/shared.ts": ["Water the plums"] },
      others: {},
    });
  });

  it("a command known by names only doesn't claim what the other's file tool wrote", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(
      async () => {
        checkout.write("built.js", "built\n");
        await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
      },
      { patches: false }
    );
    await mine.end();

    expect(await mine.panel()).toMatchObject({
      files: { "built.js": ["+built"] },
      others: { "src/plums.ts": ["Water the plums"] },
    });
  });

  it("what no session's evidence explains is listed, by nobody", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    checkout.write("notes.md", "the user's own\n");
    checkout.remove("old.ts");
    await mine.end();

    const { answer } = await mine.diff();
    expect(answer.otherChanges).toMatchObject({
      files: [
        { path: "notes.md", status: "added", by: [] },
        { path: "old.ts", status: "deleted", by: [] },
        { path: "src/plums.ts", status: "modified", by: [{ title: "Water the plums" }] },
      ],
      more: 0,
    });
  });

  it("a session in a subfolder shares the checkout around it", async () => {
    const { checkout, mine, theirs } = await two((root) => join(root, "src"));
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await theirs.command(() => checkout.write("src/built.js", "built\n"));
    await mine.end();
    await theirs.end();

    expect((await mine.panel()).others).toEqual({
      "src/built.js": ["Water the plums"],
      "src/plums.ts": ["Water the plums"],
    });
    expect(Object.keys((await theirs.panel()).files)).toEqual(["src/built.js", "src/plums.ts"]);
  });

  it("a session through a symlink shares the checkout it points at", async () => {
    const { mine, theirs } = await two((root) => {
      const dir = tempDir("polaris-link-");
      dirs.push(dir);
      const link = join(dir, "orchard");
      symlinkSync(root, link);

      return link;
    });

    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });

    expect(Object.keys((await mine.panel()).files)).toEqual(["src/pears.ts"]);
  });

  it("sessions in sibling folders share their checkout, one folder removed since included", async () => {
    const checkout = await SharedCheckout.make({ ...FILES, "docs/guide.md": lines("guide") });
    open.push(checkout);

    const mine = await (
      await checkout.session("Pears", { cwd: join(checkout.root, "src") })
    ).start();

    const theirs = await (
      await checkout.session("Plums", { cwd: join(checkout.root, "docs") })
    ).start();

    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });

    const seen = async () => ({
      own: Object.keys((await mine.panel()).files),
      teammate: (await mine.diff("turn", false, TEAMMATE)).text.includes("plum"),
    });

    expect(await seen()).toEqual({ own: ["src/pears.ts"], teammate: false });

    await theirs.command(() => checkout.remove("docs"));
    expect(await seen()).toEqual({ own: ["src/pears.ts"], teammate: false });
  });

  it("what a session did in a folder it reached by a symlink stays its own once the folder is gone", async () => {
    const checkout = await SharedCheckout.make({ ...FILES, "docs/guide.md": lines("guide") });
    open.push(checkout);
    const dir = tempDir("polaris-link-");
    dirs.push(dir);
    symlinkSync(checkout.root, join(dir, "orchard"));

    const mine = await (
      await checkout.session("Pears", { cwd: join(checkout.root, "src") })
    ).start();

    await mine.end();
    const theirs = await checkout.session("Plums", { cwd: join(dir, "orchard", "docs") });
    await theirs.start();
    await theirs.blindCommand(() => checkout.write("src/plums.ts", "plum jam\n"));
    await theirs.end();
    checkout.remove("docs");
    await mine.start();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();

    expect((await mine.panel("session")).others).toMatchObject({ "src/plums.ts": ["Plums"] });
    expect((await mine.diff("session", false, TEAMMATE)).text).not.toContain("plum");
  });

  it("a Teammate never sees what a session from elsewhere did before a Turn the Harness started", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.end();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();

    const elsewhere = tempDir("polaris-elsewhere-");
    dirs.push(elsewhere);
    const visitor = await (await checkout.session("Jam", { cwd: elsewhere })).start();
    await visitor.create("plums.ts", "plum jam\n");
    await visitor.end();

    await mine.start({ continued: true });
    await mine.create("new-pear.ts", "fresh\n");
    await mine.end();

    const joined = (await mine.diff("session", false, TEAMMATE)).text;
    expect(joined).toContain("fresh");
    expect(joined).not.toContain("plum");

    // The joined Turn alone: its change starts where the Turn before it ended.
    const [asked, continued] = [mine.turns[0]!, mine.turns[1]!];

    const own = await checkout.run(
      Effect.flatMap(EventStore, (store) =>
        attributeTurns(
          store,
          {
            sessionId: mine.id,
            firstTurnId: continued.id,
            lastTurnId: continued.id,
            since: asked.endedAt,
          },
          Effect.succeed({
            root: checkout.root,
            before: asked.checkpointAfter!,
            after: continued.checkpointAfter!,
          }),
          true
        )
      )
    );

    expect(own?.others.map(({ path }) => path)).toEqual(["plums.ts"]);
  });

  it("Turns still running are told apart against the working tree", async () => {
    const { mine, theirs } = await two();
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });

    expect((await mine.panel()).files).toEqual({ "src/pears.ts": ["-pear 3", "+pear three"] });
    expect((await theirs.panel()).files).toEqual({ "src/plums.ts": ["-plum 4", "+plum four"] });
  });

  it("a rename and a deletion stay with who made them", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(() => {
      const text = checkout.read("old.ts");
      checkout.remove("old.ts");
      checkout.write("renamed.ts", text);
    });
    await theirs.command(() => checkout.remove("src/plums.ts"));
    await mine.end();
    await theirs.end();

    const { answer } = await mine.diff();
    expect(answer.fileIndex).toMatchObject([
      { path: "renamed.ts", oldPath: "old.ts", status: "renamed" },
    ]);
    expect(Object.keys((await theirs.panel()).files)).toEqual(["src/plums.ts"]);
  });

  it("a move whose evidence names only the old path keeps both halves", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.edit("old.ts", { from: "old 1\n", to: "older\n" });
    checkout.write("moved.ts", checkout.read("old.ts"));
    checkout.remove("old.ts");
    await mine.end();

    expect((await mine.diff()).answer.fileIndex).toMatchObject([
      { path: "moved.ts", oldPath: "old.ts" },
    ]);
  });

  it("paths with spaces, quotes and other alphabets are matched", async () => {
    // Windows allows no double quote in a file name.
    const pear = process.platform === "win32" ? "a 'pear' tree/über.ts" : 'a "pear" tree/über.ts';
    const { mine, theirs } = await two();
    await mine.create(pear, "mine\n");
    await theirs.create("梅 plum.ts", "theirs\n");
    await mine.end();

    expect(await mine.panel()).toMatchObject({
      files: { [pear]: ["+mine"] },
      others: { "梅 plum.ts": ["Water the plums"] },
    });
  });
});

describe("whose work it is", () => {
  it("a Polaris Subagent's edits are its parent's", async () => {
    const { checkout, mine, theirs } = await two();
    const child = await checkout.session("Helper", { parent: mine });
    await child.start();
    await child.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await child.end();
    await mine.end();

    expect((await mine.panel()).files).toEqual({ "src/pears.ts": ["-pear 3", "+pear three"] });
    expect((await theirs.panel()).others).toEqual({ "src/pears.ts": ["Prune the pears"] });
  });

  it("a Harness Subagent's edits are its session's, also once its Turn has ended", async () => {
    const { mine, theirs } = await two();
    const helper = await mine.subagent();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" }, helper);
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.end();
    await mine.start();
    await theirs.edit("src/plums.ts", { from: "plum 9", to: "plum nine" });
    await mine.create("late.ts", "late\n", helper, mine.turns[0]);
    await mine.end();

    expect(Object.keys((await mine.panel()).files)).toEqual(["late.ts"]);
    expect(Object.keys((await mine.panel("session")).files)).toEqual(["late.ts", "src/pears.ts"]);
  });

  it("another's Turn that began before this one still counts", async () => {
    const checkout = await SharedCheckout.make(FILES);
    open.push(checkout);
    const theirs = await (await checkout.session("Water the plums")).start();
    const mine = await (await checkout.session("Prune the pears")).start();
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();

    expect((await mine.panel()).others).toEqual({ "src/plums.ts": ["Water the plums"] });
  });

  it("across a session's Turns, what another's Turn between them did is the other's", async () => {
    const checkout = await SharedCheckout.make(FILES);
    open.push(checkout);
    const mine = await checkout.session("Prune the pears");
    const theirs = await checkout.session("Water the plums");
    await mine.start();
    // No evidence of its own: its Turn ran alone, so what changed is its.
    await mine.blindCommand(() => checkout.write("built.js", "built\n"));
    await mine.end();
    await theirs.start();
    await theirs.blindCommand(() => checkout.write("src/plums.ts", "plum\n"));
    await theirs.end();
    await mine.start();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();

    const { files, others } = await mine.panel("session");
    expect(Object.keys(files)).toEqual(["built.js", "src/pears.ts"]);
    expect(others).toEqual({ "src/plums.ts": ["Water the plums"] });
  });
});

describe("a session with nobody to share with", () => {
  it("alone: the same answer as before, whatever wrote the files", async () => {
    const checkout = await SharedCheckout.make(FILES);
    open.push(checkout);
    const mine = await (await checkout.session("Prune the pears")).start();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.blindCommand(() => checkout.write("built.js", "built\n"));
    checkout.write("notes.md", "the user's own\n");
    await mine.end();

    const [now, before] = [await mine.diff(), await mine.diff("turn", false)];
    expect(now.text).toBe(before.text);
    expect({ ...now.answer, blobId: "" }).toEqual({ ...before.answer, blobId: "" });
    expect(Object.keys(now.panel.files)).toEqual(["built.js", "notes.md", "src/pears.ts"]);
  });

  it("another session that only read leaves it alone", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.blindCommand(() => checkout.write("built.js", "built\n"));
    await theirs.command(() => {}, { command: "cat src/plums.ts" });
    await theirs.command(() => {}, { command: "bun test" });
    await mine.end();
    await theirs.end();

    expect(await mine.panel()).toEqual({
      files: { "built.js": ["+built"] },
      marked: {},
      others: null,
    });
  });

  it("another session whose command left something running still shares the checkout", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.command(() => {}, { command: "(sleep 5; make plums) &" });
    await theirs.end();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    checkout.write("src/plums.ts", "late\n");
    await mine.end();

    expect(await mine.panel()).toEqual({
      files: { "src/pears.ts": ["-pear 3", "+pear three"] },
      marked: {},
      others: { "src/plums.ts": [] },
    });
    expect((await mine.diff("turn", false, TEAMMATE)).text).not.toContain("late");
  });

  it("another repository's session, or a Turn that ended before, changes nothing", async () => {
    const checkout = await SharedCheckout.make(FILES);
    const elsewhere = await SharedCheckout.make(FILES);
    open.push(checkout, elsewhere);
    const before = await (await checkout.session("Earlier")).start();
    await before.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await before.end();
    const mine = await (await checkout.session("Prune the pears")).start();
    const away = await (await checkout.session("Away", { cwd: elsewhere.root })).start();
    await away.end();
    await mine.blindCommand(() => checkout.write("built.js", "built\n"));
    await mine.end();

    expect((await mine.panel()).others).toBeNull();
  });

  it("a Client that doesn't ask gets everything that changed", async () => {
    const { mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.end();

    const { panel } = await mine.diff("turn", false);
    expect(Object.keys(panel.files)).toEqual(["src/pears.ts", "src/plums.ts"]);
    expect(panel.others).toBeNull();
  });
});

describe("a Teammate's Share of one session", () => {
  it("the other's changes stay out whether its Client asks, declines or predates the question", async () => {
    const { mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.end();

    for (const scope of ["turn", "session"] as const)
      for (const attributed of [true, false, undefined]) {
        const { answer, text } = await mine.diff(scope, attributed, TEAMMATE);

        expect(answer.fileIndex.map(({ path }) => path)).toEqual(["src/pears.ts"]);
        expect(answer.otherChanges).toEqual({ files: [], more: 1 });
        expect(text).not.toContain("plum");
      }
  });

  it("is refused, never answered whole, when there is nothing to attribute with", async () => {
    const { checkout, mine } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();
    const { id, turns } = mine;

    const refused = (spec: DiffSpec, store: "store" | "none") =>
      checkout.run(
        Effect.flatMap(EventStore, (found) =>
          handleGitDiff({ cwd: checkout.root, spec }, store === "store" ? found : null)
        ).pipe(
          Effect.provideService(RequestShare, TEAMMATE),
          Effect.provide(makeFakeBlobChannel().layer),
          Effect.flip,
          Effect.map(({ _tag }) => _tag)
        )
      );

    const turn = DiffSpec.cases.Turn.make({ sessionId: id, turnId: turns[0]!.id });

    expect(await refused(turn, "none")).toBe("GitError");
    expect(await refused(DiffSpec.cases.WorkingTree.make({ base: null }), "store")).toBe(
      "GitError"
    );
    expect(
      await refused(
        DiffSpec.cases.Turn.make({ sessionId: SessionId.make("gone"), turnId: turns[0]!.id }),
        "store"
      )
    ).toBe("NotFound");
  });

  /** What a Teammate reads of `session`'s Turn: its paths, how much was left out, and the patch. */
  const read = async (session: SharedSession, scope: "turn" | "session" = "turn") => {
    const { answer, text } = await session.diff(scope, true, TEAMMATE);

    return {
      files: answer.fileIndex.flatMap(({ path, oldPath }) => [path, ...(oldPath ? [oldPath] : [])]),
      other: answer.otherChanges,
      marked: answer.fileIndex.some((file) => file.alsoChangedBy !== undefined),
      text,
      trees: answer.trees,
    };
  };

  it("a file another may have written unrecorded during its command is left out and counted", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.command(() =>
      theirs.blindCommand(() => checkout.write("src/private.ts", "secret plan\n"))
    );
    await mine.end();
    await theirs.end();

    const { files, other, text } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
    expect(text).not.toContain("secret plan");
  });

  it("so is a file its file tool edited that holds a line nobody recorded", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.blindCommand(() =>
      checkout.write(
        "src/shared.ts",
        checkout.read("src/shared.ts").replace("shared 12\n", "secret plan\n")
      )
    );
    await mine.edit("src/shared.ts", { from: "shared 3\n", to: "mine\n" });
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();
    await theirs.end();

    const { files, other, text } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
    expect(text).not.toContain("secret plan");
  });

  it("while the other's Turn runs, a write may not be recorded yet: only its file tools' edits show", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    let record = async () => {};

    await mine.command(() => {
      record = theirs.creating("src/private.ts", "secret plan\n");
      checkout.write("built.js", "built\n");
    });
    await mine.end();
    expect((await read(mine)).files).toEqual(["src/pears.ts"]);

    await record();
    await theirs.end();
    expect((await read(mine)).files).toEqual(["built.js", "src/pears.ts"]);
  });

  it("what its command did before the other could write unrecorded is still shown", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(() => checkout.write("built.js", "built\n"));
    await mine.say();
    await theirs.blindCommand(() => checkout.write("src/plums.ts", "secret plan\n"));
    await mine.end();
    await theirs.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["built.js"]);
    expect(other).toEqual({ files: [], more: 1 });
  });

  /** A session that started in another repository, at work meanwhile. */
  const fromElsewhere = async (checkout: SharedCheckout) => {
    const repository = await SharedCheckout.make(FILES);
    open.push(repository);

    return (await checkout.session("Away", { cwd: repository.root })).start();
  };

  const alone = async () => {
    const checkout = await SharedCheckout.make(FILES);
    open.push(checkout);

    return { checkout, mine: await (await checkout.session("Prune the pears")).start() };
  };

  it("a session started in another folder whose file tool writes here is another session's work", async () => {
    const { checkout, mine } = await alone();
    const away = await fromElsewhere(checkout);
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await away.create("src/private.ts", "secret plan\n");
    await mine.end();
    await away.end();

    const { files, other, text } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
    expect(text).not.toContain("secret plan");
  });

  it("so is one whose command names a path here", async () => {
    const { checkout, mine } = await alone();
    const away = await fromElsewhere(checkout);
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await away.blindCommand(() => checkout.write("src/private.ts", "secret plan\n"), {
      command: `cp plan.md ${checkout.root}/src/private.ts`,
    });
    await mine.end();
    await away.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
  });

  it("so is one that spells this folder another way its volume takes", async () => {
    const { checkout, mine } = await alone();
    const away = await fromElsewhere(checkout);
    const { root } = checkout;
    const cased = join(dirname(root), basename(root).toUpperCase());
    const spelled = [`${dirname(root)}//${basename(root)}`, ...(existsSync(cased) ? [cased] : [])];
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });

    for (const [at, folder] of spelled.entries()) {
      away.rootAs = folder;
      await away.create(`src/tool${at}.ts`, "secret plan\n");
      await away.blindCommand(() => checkout.write(`src/shell${at}.ts`, "secret plan\n"), {
        command: `cp plan.md ${folder}/src/shell${at}.ts`,
      });
    }

    await mine.end();
    await away.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: spelled.length * 2 });
  });

  it("so is one that names this folder through the symlink the session started below", async () => {
    const checkout = await SharedCheckout.make(FILES);
    open.push(checkout);
    const dir = tempDir("polaris-link-");
    dirs.push(dir);
    const link = join(dir, "orchard");
    symlinkSync(checkout.root, link);
    const mine = await (await checkout.session("Pears", { cwd: join(link, "src") })).start();
    const [tool, shell] = [await fromElsewhere(checkout), await fromElsewhere(checkout)];
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    tool.rootAs = link;
    await tool.create("docs/tool.md", "secret plan\n");
    await shell.blindCommand(() => checkout.write("docs/shell.md", "secret plan\n"), {
      command: `cp plan.md ${link}/docs/shell.md`,
    });
    await mine.end();
    await tool.end();
    await shell.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 2 });
  });

  it("so is one whose command was seen to change nothing in its own repository", async () => {
    const { checkout, mine } = await alone();
    const away = await fromElsewhere(checkout);
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await away.command(() => {}, { command: `cp plan.md ${checkout.root}/src/private.ts` });
    checkout.write("src/private.ts", "secret plan\n");
    await mine.end();
    await away.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
  });

  it("one that stayed in its own folder hides nothing", async () => {
    const { checkout, mine } = await alone();
    const away = await fromElsewhere(checkout);
    await mine.blindCommand(() => checkout.write("built.js", "built\n"));
    await away.blindCommand(() => {});
    await mine.end();
    await away.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["built.js"]);
    expect(other).toBeUndefined();
  });

  it("a file both changed that can't be told apart is left out and counted", async () => {
    const { mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/shared.ts", { from: "shared 3\n", to: "theirs\n" });
    await mine.edit("src/shared.ts", { from: "theirs\nshared 4\n", to: "theirs and mine\n" });
    await mine.end();

    const { files, other, marked, text } = await read(mine);
    expect({ files, other, marked }).toEqual({
      files: ["src/pears.ts"],
      other: { files: [], more: 1 },
      marked: false,
    });
    expect(text).not.toContain("theirs");
    // The owner's own Clients still see it, marked.
    expect((await mine.panel()).marked).toEqual({ "src/shared.ts": ["Water the plums"] });
  });

  it("a file whose edits are told apart is left out too: the other's lines are its context", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/shared.ts", { from: "shared 5\n", to: "secret plan\n" });
    await mine.edit("src/shared.ts", { from: "shared 7\n", to: "mine\n" });
    await mine.end();

    expect((await mine.diff()).text).toContain("secret plan");
    const { files, other, text, trees } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
    expect(text).not.toContain("secret plan");

    for (const tree of [trees!.base, trees!.head])
      expect(await gitText(checkout.root, ["show", `${tree}:src/shared.ts`])).not.toContain(
        "secret plan"
      );
  });

  it("moving a file the other had edited doesn't carry its lines over", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.edit("src/shared.ts", { from: "shared 5\n", to: "secret plan\n" });
    await mine.command(() => move(checkout, "src/shared.ts", "src/moved.ts"));
    await mine.command(() => checkout.write("built.js", "built\n"));
    await mine.end();
    await theirs.end();

    const { files, other, text } = await read(mine);
    expect(files).toEqual(["built.js", "src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 2 });
    expect(text).not.toContain("secret plan");
  });

  it("nor does moving a file the other had just made, which leaves no trace of the old path", async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.create("plan.md", "secret plan\n");
    await mine.command(() => move(checkout, "plan.md", "notes.md"));
    await mine.end();

    const { files, other, text } = await read(mine);
    expect(files).toEqual(["src/pears.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
    expect(text).not.toContain("secret plan");
  });

  it("across Turns, a file made in the other's lone Turn and moved in a later one stays out", async () => {
    const checkout = await SharedCheckout.make(FILES);
    open.push(checkout);
    const mine = await checkout.session("Prune the pears");
    const theirs = await checkout.session("Water the plums");
    await mine.start();
    await mine.edit("src/pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();
    await theirs.start();
    await theirs.create("plan.md", "secret plan\n");
    await theirs.end();
    await mine.start();
    await mine.command(() => move(checkout, "plan.md", "notes.md"));
    await mine.end();

    const { files, text } = await read(mine, "session");
    expect(files).toEqual(["src/pears.ts"]);
    expect(text).not.toContain("secret plan");
  });

  it("its own rename is still shown as one", async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.edit("src/plums.ts", { from: "plum 4", to: "plum four" });
    await mine.command(() => move(checkout, "old.ts", "renamed.ts"));
    await mine.end();
    await theirs.end();

    const { files, other } = await read(mine);
    expect(files).toEqual(["renamed.ts", "old.ts"]);
    expect(other).toEqual({ files: [], more: 1 });
  });
});
