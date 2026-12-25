/**
 * What a Teammate reads, whatever another session's Turns left at work in the checkout (ADR 0153):
 * over real git, Turns that ran alone or overlapped, whose Subagents and background commands wrote later.
 */
import { expect } from "bun:test";
import { gen, type InferGenRecord, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { pbtRuns, pbtTimeout } from "../../verification/pbt.ts";
import { type SubagentId, WorkspaceId } from "@polaris/protocol";
import { ACTS, acts, adding, PATHS, runsCommand, toolAdds } from "./steps.testing.ts";
import { SharedCheckout, type SharedSession, TEAMMATE } from "./testing.ts";

const THEIRS = WorkspaceId.make("w-theirs");

const RUNS = pbtRuns(20);

/** Real git makes a case take more than a second. */
const options = {
  maxRuns: RUNS,
  timeout: pbtTimeout(RUNS, 12_000),
  suppressHealthChecks: ["TooSlow"],
} as const;

const path = gen.constantFrom(...PATHS);

/** How a Subagent writes: `late` isn't recorded until the end, `named` has no patch. */
const HOW = ["tool", "late", "named", "command"] as const;

const LEAVES = ["nothing", "a Subagent", "a background command"] as const;

const stepOf = {
  mine: gen.constantFrom(...ACTS),
  path,
  to: path,
  /** What the other session left at work writes in this step, if anything still is. */
  theirs: gen.oneOf(gen.constant(null), gen.record({ path, how: gen.constantFrom(...HOW) })),
  /** It writes while this session's command runs, before that does its own part. */
  during: gen.bool(),
};

type Step = InferGenRecord<typeof stepOf>;

/** Another session's Turn, then one of this session's. */
const roundOf = {
  /** The other's Turn ends only after this session's began. */
  overlaps: gen.bool(),
  writes: gen.oneOf(gen.constant(null), path),
  leaves: gen.constantFrom(...LEAVES),
  steps: gen.array(gen.record(stepOf), { minLength: 1, maxLength: 2 }),
};

type Round = InferGenRecord<typeof roundOf>;

const script = gen.record({
  /** Where the other session started. */
  elsewhere: gen.bool(),
  /** This session has a Turn before the first round. */
  before: gen.bool(),
  rounds: gen.array(gen.record(roundOf), { minLength: 1, maxLength: 3 }),
  scope: gen.constantFrom("turn", "session"),
  /** How the other's work ends: all of it recorded, or its Subagents cut short with it unrecorded. */
  ends: gen.constantFrom("recorded", "interrupted", "never recorded"),
});

type Writes = (written: NonNullable<Step["theirs"]>, line: string) => Promise<void>;

class Play {
  private count = 0;
  private readonly pending: Array<() => Promise<void>> = [];
  private readonly subagents: Array<SubagentId> = [];
  private left: Writes | null = null;
  /** What the other session wrote since this session's Turn began, and since its first did. */
  readonly lines = { turn: new Array<string>(), session: new Array<string>() };
  /** Whether the Daemon knows that the other session wrote here. */
  known: boolean;

  constructor(
    readonly checkout: SharedCheckout,
    readonly mine: SharedSession,
    readonly theirs: SharedSession,
    private readonly elsewhere: boolean
  ) {
    this.known = !elsewhere;
  }

  private line() {
    const line = `theirs ${this.count++};\n`;

    this.lines.turn.push(line.trim());
    this.lines.session.push(line.trim());

    return line;
  }

  private async subagent(): Promise<Writes> {
    const { checkout, theirs } = this;
    const subagentId = await theirs.subagent();
    this.subagents.push(subagentId);
    const turnId = theirs.turns.at(-1)!.id;

    return async ({ path: at, how }, line) => {
      const text = adding(checkout, at, line);
      const by = { subagentId, turn: theirs.turns.find(({ id }) => id === turnId)! };

      if (how === "late") {
        this.pending.push(theirs.creating(at, text, by));

        return;
      }

      if (how === "tool") await theirs.create(at, text, subagentId, by.turn);
      else if (how === "named") await theirs.createNamed(at, text, by);
      else
        await theirs.blindCommand(() => checkout.write(at, text), {
          ...by,
          command: `tee ${checkout.root}/${at}`,
        });
      this.known = true;
    };
  }

  private async leave(what: Round["leaves"]) {
    const { checkout, theirs } = this;

    if (what === "nothing") return;

    if (what === "a Subagent") {
      this.left = await this.subagent();

      return;
    }

    await theirs.blindCommand(() => {}, { command: `(sleep 9; make ${checkout.root}/plan) &` });
    this.known = true;
    this.left = async ({ path: at }, line) => checkout.write(at, adding(checkout, at, line));
  }

  private async step({ theirs, during, ...act }: Step) {
    const { left } = this;

    const others = async () =>
      theirs === null || left === null ? undefined : left(theirs, this.line());

    const inCommand = during && runsCommand(act.mine);

    if (!inCommand) await others();
    await acts(this.mine, act, `mine ${this.count++}\n`, inCommand ? others : null);
  }

  async round({ overlaps, writes, leaves, steps }: Round) {
    await this.theirs.start();

    if (writes !== null) {
      await toolAdds(this.theirs, writes, this.line());
      this.known = true;
    }

    await this.leave(leaves);

    if (!overlaps) await this.theirs.end();
    this.lines.turn.length = 0;

    if (this.mine.turns.length === 0) this.lines.session.length = 0;

    await this.mine.start();
    const [first, ...rest] = steps;
    await this.step(first!);

    if (overlaps) await this.theirs.end();

    for (const one of rest) await this.step(one);
    await this.mine.end();
  }

  async interrupt() {
    for (const id of this.subagents) await this.theirs.endSubagent(id, "interrupted");
  }

  async record() {
    for (const item of this.pending.splice(0)) await item();

    this.known ||= !this.elsewhere;
  }
}

const played = async (elsewhere: boolean, run: (play: Play) => Promise<void>) => {
  const checkout = await SharedCheckout.make({ "a.md": "base 1\nbase 2\n" });
  const repository = elsewhere ? await SharedCheckout.make({ "a.md": "elsewhere\n" }) : null;

  try {
    const cwd = repository?.root ?? checkout.root;
    const workspace = await checkout.workspace(THEIRS, cwd);
    const theirs = await checkout.session("Theirs", { cwd, workspace });
    const mine = await checkout.session("Prune the pears");
    await run(new Play(checkout, mine, theirs, elsewhere));
  } finally {
    await checkout.close();
    await repository?.close();
  }
};

/** The other's Turn alone leaves something, which makes `b.md` while this session's command runs. */
const outlived = (
  leaves: Round["leaves"],
  scope: "turn" | "session",
  mine: Step["mine"] = "write"
) => ({
  elsewhere: false,
  before: true,
  scope,
  ends: "recorded" as const,
  rounds: [
    {
      overlaps: false,
      writes: null,
      leaves,
      steps: [
        { mine, path: "b.md", to: "c.md", theirs: { path: "b.md", how: "named" }, during: true },
      ],
    } satisfies Round,
  ],
});

/** Its Subagent's write, while this session's command runs, is in no item. */
const cutShort = {
  elsewhere: false,
  before: true,
  scope: "session" as const,
  rounds: [
    {
      overlaps: true,
      writes: null,
      leaves: "a Subagent",
      steps: [
        {
          mine: "write",
          path: "b.md",
          to: "b.md",
          theirs: { path: "c.md", how: "late" },
          during: true,
        },
      ],
    } satisfies Round,
  ],
};

const idle: Step = { mine: "nothing", path: "a.md", to: "a.md", theirs: null, during: false };

propTest(
  "a Teammate reads no line that another session, or what its Turns left at work, wrote meanwhile",
  options,
  property(script, ({ elsewhere, before, rounds, scope, ends }, trial) =>
    played(elsewhere, async (play) => {
      if (before) await (await play.mine.start()).end();

      for (const one of rounds) await play.round(one);

      const settled = [
        async () => {},
        ...(ends === "recorded" ? [() => play.record()] : []),
        ...(ends === "interrupted" ? [() => play.interrupt()] : []),
        () => play.checkout.removeWorkspace(THEIRS),
      ];

      // While it is at work, once that ended, and once its Workspace is removed.
      for (const settle of settled) {
        await settle();

        if (!play.known) continue;
        const { text, answer } = await play.mine.diff(scope, true, TEAMMATE);

        if (answer.fileIndex.length > 0) trial.collect("shown");

        for (const line of play.lines[scope]) expect(text).not.toContain(line);
      }
    })
  )
    .example([outlived("a Subagent", "session")])
    .example([outlived("a Subagent", "turn", "swap")])
    .example([outlived("a background command", "session", "swap")])
    .example([outlived("a background command", "turn")])
    .example([{ ...outlived("a Subagent", "session"), elsewhere: true }])
    .example([{ ...outlived("a background command", "turn"), elsewhere: true }])
    .example([{ ...cutShort, ends: "interrupted" }])
    .example([{ ...cutShort, ends: "never recorded" }])
    // Known here by its Turn's own write, before any of its Subagent's is recorded.
    .example([
      {
        elsewhere: true,
        before: false,
        ends: "recorded",
        scope: "turn",
        rounds: [
          { overlaps: false, writes: "a.md", leaves: "nothing", steps: [idle] },
          {
            overlaps: false,
            writes: null,
            leaves: "a Subagent",
            steps: [{ ...idle, theirs: { path: "a.md", how: "late" } }],
          },
        ],
      },
    ])
    .cover("shown", 0)
);

propTest(
  "another session's Turns that wrote nothing change no diff of the owner's",
  options,
  property(script, ({ elsewhere, before, rounds, scope }) =>
    played(elsewhere, async (play) => {
      if (before) await (await play.mine.start()).end();

      for (const one of rounds)
        await play.round({
          ...one,
          overlaps: false,
          writes: null,
          steps: one.steps.map((step) => ({ ...step, theirs: null })),
        });

      const everything = await play.mine.diff(scope, false);
      const { text, panel } = await play.mine.diff(scope);
      expect(text).toBe(everything.text);
      expect(panel.others).toBeNull();

      if (rounds.some(({ leaves }) => leaves !== "nothing")) return;
      const shared = await play.mine.diff(scope, true, TEAMMATE);
      expect(shared.text).toBe(everything.text);
    })
  )
);
