/** Accepting, and reviewing, a session's work when another shared its checkout (ADR 0153). */
import { afterEach, expect, test } from "bun:test";
import { AcceptBranch, type AcceptRefused, DomainEvent, ReviewSubject } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { pendingReviewCheckoutGit } from "../engine/testing.ts";
import { SharedCheckout, type SharedSession } from "../git/attribution/testing.ts";
import { gitText } from "../git/git.ts";
import { HEAVY_GIT_MS } from "../git/testing.ts";
import { resolveRange, reviewedRange } from "../reviewer/range.ts";
import { HarnessRegistry, ServiceError } from "../services.ts";
import { AcceptRpcs, AcceptRpcsLive } from "./AcceptRpcs.ts";

const open: Array<SharedCheckout> = [];

afterEach(async () => {
  for (const checkout of open.splice(0)) await checkout.close();
});

const lines = (name: string) =>
  Array.from({ length: 20 }, (_, at) => `${name} ${at + 1}\n`).join("");

const two = async () => {
  const checkout = await SharedCheckout.make({
    "pears.ts": lines("pear"),
    "both.ts": lines("both"),
  });

  open.push(checkout);
  const mine = await (await checkout.session("Prune the pears")).start();
  const theirs = await (await checkout.session("Water the plums")).start();

  return { checkout, mine, theirs };
};

const accepting = AcceptRpcsLive.pipe(
  Layer.provide(
    Layer.succeed(HarnessRegistry)({
      get: () => Effect.fail(new ServiceError({ service: "HarnessRegistry", message: "none" })),
      all: Effect.succeed([]),
    })
  )
);

const plan = ({ checkout, id }: SharedSession) =>
  checkout.run(
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(AcceptRpcs);

      return yield* client["session.acceptPlan"]({ sessionId: id, throughTurnId: null });
    }).pipe(Effect.provide(accepting), Effect.scoped)
  );

/** Accepts every Turn, then commits them, one commit each. */
const commit = async ({ checkout, id, turns }: SharedSession) => {
  await checkout.commit(
    DomainEvent.cases.TurnsAccepted.make({
      sessionId: id,
      throughTurnId: turns.at(-1)!.id,
      throughIndex: turns.length - 1,
      revertLaterTurns: false,
      acceptedBy: "MacBook",
    })
  );

  return checkout.run(
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(AcceptRpcs);

      return yield* client["session.commitAccepted"]({
        sessionId: id,
        throughTurnId: turns.at(-1)!.id,
        branch: AcceptBranch.cases.Current.make({}),
        granularity: "per-turn",
        title: "Prune",
        body: "",
        turnTitles: turns.map((_, at) => `Prune ${at + 1}`),
      });
    }).pipe(Effect.provide(accepting), Effect.scoped)
  );
};

const everyTurn = ({ id }: SharedSession) =>
  ReviewSubject.cases.SessionTurns.make({ sessionId: id, firstTurnId: null, lastTurnId: null });

const reviewRange = (session: SharedSession) =>
  session.checkout.run(
    resolveRange(everyTurn(session), null, null).pipe(Effect.provide(pendingReviewCheckoutGit))
  );

const refusal = (failed: Promise<unknown>): Promise<string> =>
  failed.then(
    () => "",
    // SAFETY: the RPC's declared refusal; any other failure has no `reason` and fails the match.
    (cause: AcceptRefused) => cause.reason
  );

const committed = ({ root }: SharedCheckout, path: string) =>
  gitText(root, ["show", `HEAD:${path}`]);

const status = ({ root }: SharedCheckout) => gitText(root, ["status", "--porcelain"]);

test(
  "what another session did before a Turn the Harness started stays out of its commit",
  async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.end();
    await mine.edit("pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();
    await commit(mine);

    // All of their work falls between the committed Turn and the one that continues it.
    await theirs.start();
    await theirs.create("plums.ts", "plum\n");
    await theirs.end();
    await mine.start({ continued: true });
    await mine.create("new-pear.ts", "fresh\n");
    await mine.end();

    const shown = await plan(mine);
    expect(shown).toMatchObject({ files: 1, additions: 1 });
    expect(shown.turns.map(({ files }) => files)).toEqual([1]);

    await commit(mine);
    expect(await gitText(checkout.root, ["show", "--name-only", "--format=%s"])).toBe(
      "Prune 1\n\nnew-pear.ts"
    );
    expect(await status(checkout)).toBe("?? plums.ts");
  },
  HEAVY_GIT_MS
);

test(
  "a commit holds the files the panel shows, and leaves the other session's uncommitted",
  async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.create("plums.ts", "plum\n");
    checkout.write("notes.md", "the user's own\n");
    await mine.end();
    await mine.start();
    await mine.create("new-pear.ts", "fresh\n");
    await theirs.edit("plums.ts", { from: "plum", to: "damson" });
    await mine.end();

    const shown = await plan(mine);
    expect(shown).toMatchObject({ files: 2, additions: 2, deletions: 1 });
    expect(shown.turns.map(({ files }) => files)).toEqual([1, 1]);
    expect(Object.keys((await mine.panel("session")).files)).toHaveLength(2);

    await commit(mine);
    expect(await gitText(checkout.root, ["log", "--name-only", "--format=%s", "-2"])).toBe(
      "Prune 2\n\nnew-pear.ts\nPrune 1\n\npears.ts"
    );
    expect(await status(checkout)).toBe("?? notes.md\n?? plums.ts");
  },
  HEAVY_GIT_MS
);

test(
  "a file both changed, lines apart: only this session's lines are committed",
  async () => {
    const { checkout, mine, theirs } = await two();
    await theirs.edit("both.ts", { from: "both 15\n", to: "theirs\n" });
    await mine.edit("both.ts", { from: "both 3\n", to: "mine\n" });
    await mine.end();

    await commit(mine);

    const now = await committed(checkout, "both.ts");
    expect(now).toContain("mine");
    expect(now).not.toContain("theirs");
    expect(checkout.read("both.ts")).toContain("theirs");
  },
  HEAVY_GIT_MS
);

test(
  "changes that can't be told apart are refused, in the plan too, and nothing is committed",
  async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();
    await mine.start();
    await theirs.edit("both.ts", { from: "both 3\n", to: "theirs\n" });
    await mine.edit("both.ts", { from: "theirs\nboth 4\n", to: "theirs and mine\n" });
    await mine.end();
    const head = await gitText(checkout.root, ["rev-parse", "HEAD"]);

    const reason =
      "another Agent Session in this checkout changed the same files as these Turns, and the " +
      'changes can\'t be told apart ("Water the plums": both.ts); commit those files yourself ' +
      "first, or run the sessions in separate Worktrees";

    expect(await refusal(plan(mine))).toBe(reason);
    expect(await refusal(commit(mine))).toBe(reason);
    expect(await gitText(checkout.root, ["rev-parse", "HEAD"])).toBe(head);

    // As the refusal says: once the user has committed the file, the rest goes in.
    await gitText(checkout.root, ["commit", "-qm", "Both", "both.ts"]);
    expect((await commit(mine)).commits).toHaveLength(1);
    expect(await status(checkout)).toBe("");
  },
  HEAVY_GIT_MS
);

test(
  "a part that needs the other's uncommitted lines is refused before the first commit",
  async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("pears.ts", { from: "pear 3", to: "pear three" });
    await mine.end();
    await theirs.edit("both.ts", { from: "both 3\n", to: "theirs 1\ntheirs 2\ntheirs 3\n" });
    await mine.start();
    await theirs.edit("both.ts", { from: "both 15\n", to: "theirs\n" });
    await mine.edit("both.ts", { from: "theirs 2\n", to: "mine\n" });
    await mine.end();
    const head = await gitText(checkout.root, ["rev-parse", "HEAD"]);

    expect((await mine.panel()).files).toEqual({ "both.ts": ["-theirs 2", "+mine"] });
    expect(await refusal(commit(mine))).toContain("Turn 2's part of both.ts can't be committed");
    expect(await gitText(checkout.root, ["rev-parse", "HEAD"])).toBe(head);
  },
  HEAVY_GIT_MS
);

test(
  "the Risk Summary reads what the panel shows",
  async () => {
    const { checkout, mine, theirs } = await two();
    await mine.edit("pears.ts", { from: "pear 3", to: "pear three" });
    await theirs.create("plums.ts", "plum\n");
    await theirs.edit("both.ts", { from: "both 15\n", to: "theirs\n" });
    await mine.edit("both.ts", { from: "both 3\n", to: "mine\n" });
    await mine.end();

    const range = await reviewRange(mine);
    const reviewed = await gitText(checkout.root, ["diff", range.base, range.head]);
    expect(reviewed).toBe((await mine.diff("session")).text.trim());
    expect(reviewed).not.toContain("plum");
  },
  HEAVY_GIT_MS
);

test(
  "evidence that arrives after a Risk Summary gives a new key, and the old one still reads what it covered",
  async () => {
    const { checkout, mine, theirs } = await two();
    const recorded: Array<() => Promise<void>> = [];
    await mine.edit("pears.ts", { from: "pear 3", to: "pear three" });
    await mine.command(() => void recorded.push(theirs.creating("plums.ts", "plum\n")));
    await theirs.edit("both.ts", { from: "both 3\n", to: "theirs\n" });
    await mine.end();

    const names = (base: string, head: string) =>
      gitText(checkout.root, ["diff", "--name-only", base, head]);

    const early = await reviewRange(mine);
    expect(await names(early.base, early.head)).toBe("pears.ts\nplums.ts");
    expect((await reviewRange(mine)).key).toEqual(early.key);

    for (const record of recorded) await record();
    const late = await reviewRange(mine);
    expect(await names(late.base, late.head)).toBe("pears.ts");
    expect(late.key.head).toBe(early.key.head);
    expect(late.key).not.toEqual(early.key);
    expect(late.note).toContain("Other files changed in the checkout");

    const again = await checkout.run(
      reviewedRange({ subject: everyTurn(mine), checkoutId: null, key: early.key }).pipe(
        Effect.provide(pendingReviewCheckoutGit)
      )
    );

    expect(await names(again.base, again.head)).toBe("pears.ts\nplums.ts");
  },
  HEAVY_GIT_MS
);

test(
  "a file another session may have written unrecorded during a command here is refused, naming it",
  async () => {
    const { checkout, mine, theirs } = await two();
    await mine.command(() => theirs.blindCommand(() => checkout.write("plums.ts", "plum\n")));
    await mine.end();
    await theirs.end();

    const reason = await refusal(commit(mine));
    expect(reason).toContain("plums.ts");
    expect(reason).toContain("Water the plums");
    expect(await status(checkout)).toContain("plums.ts");
  },
  HEAVY_GIT_MS
);

test(
  "so is one another session's running command may have written, in the plan and the commit",
  async () => {
    const { checkout, mine } = await two();
    await mine.command(() => checkout.write("plums.ts", "plum\n"));
    await mine.end();

    for (const refused of [plan(mine), commit(mine)]) {
      const reason = await refusal(refused);
      expect(reason).toContain("plums.ts");
      expect(reason).toContain("Water the plums");
    }

    expect(await status(checkout)).toContain("plums.ts");
  },
  HEAVY_GIT_MS
);
