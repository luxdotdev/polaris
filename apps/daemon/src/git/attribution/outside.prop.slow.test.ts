/**
 * What a Teammate reads, whatever a session from another repository did in the shared checkout
 * meanwhile (ADR 0153): over real git, with its files moved, removed, and its Turn still open.
 */
import { expect } from "bun:test";
import { gen, type InferGenRecord, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { pbtRuns, pbtTimeout } from "../../verification/pbt.ts";
import { SharedCheckout, type SharedSession, TEAMMATE } from "./testing.ts";

const PATHS = ["a.md", "b.md", "c.md"] as const;

const RUNS = pbtRuns(20);

/** Real git makes a case take most of a second, and unsure coverage takes more cases. */
const options = {
  maxRuns: RUNS,
  timeout: pbtTimeout(RUNS, 8_000),
  suppressHealthChecks: ["TooSlow"],
} as const;

const path = gen.constantFrom(...PATHS);

/** `late`: written, but its item isn't recorded until its Turn ends. */
const theirs = gen.record({
  path,
  how: gen.constantFrom("tool", "late", "command"),
});

const stepOf = {
  /** Null: the outside session does nothing in this step. */
  theirs: gen.oneOf(gen.constant(null), theirs),
  mine: gen.constantFrom("nothing", "tool", "write", "move", "blind move", "remove"),
  path,
  to: path,
  /** The outside session writes while this one's command runs, before it does its own part. */
  during: gen.bool(),
};

type Step = InferGenRecord<typeof stepOf>;

const script = gen.record({
  steps: gen.array(gen.record(stepOf), { minLength: 1, maxLength: 5 }),
  /** Its Turn has ended, and every item is recorded, when the diff is read. */
  ended: gen.bool(),
});

/** One session's line, added below the first one of a file, or as a new file. */
const adding = (checkout: SharedCheckout, at: string, line: string) => {
  if (!checkout.has(at)) return line;
  const [first = "", ...rest] = checkout.read(at).split("\n");

  return `${first}\n${line}${rest.join("\n")}`;
};

const toolAdds = async (session: SharedSession, at: string, line: string) => {
  const { checkout } = session;

  if (!checkout.has(at)) return session.create(at, line);
  const first = `${checkout.read(at).split("\n")[0]}\n`;

  return session.edit(at, { from: first, to: `${first}${line}` });
};

/** One step in which the outside session makes `b.md`, and this one does `mine`. */
const making = (how: "tool" | "command", mine: Step["mine"], during = false): Step => ({
  theirs: { path: "b.md", how },
  mine,
  path: "b.md",
  to: "c.md",
  during,
});

/** The two sessions, playing steps on real files. */
class Play {
  private count = 0;
  /** Items of the outside session still to be recorded. */
  private readonly pending: Array<() => Promise<void>> = [];
  /** Whether the Daemon knows that the outside session wrote here. */
  known = false;

  constructor(
    readonly checkout: SharedCheckout,
    readonly mine: SharedSession,
    readonly away: SharedSession
  ) {}

  private async write({ path: at, how }: NonNullable<Step["theirs"]>) {
    const line = `theirs ${this.count++}\n`;
    const text = adding(this.checkout, at, line);

    if (how === "late") {
      this.pending.push(this.away.creating(at, text));

      return;
    }

    if (how === "tool") await toolAdds(this.away, at, line);
    else
      await this.away.blindCommand(() => this.checkout.write(at, text), {
        command: `tee ${this.checkout.root}/${at}`,
      });
    this.known = true;
  }

  async step({ theirs: written, mine, path: at, to, during }: Step) {
    const { checkout } = this;
    const others = async () => (written === null ? undefined : this.write(written));
    const inCommand = during && (mine === "write" || mine === "move" || mine === "remove");

    if (!inCommand) await others();
    const line = `mine ${this.count++}\n`;
    const movable = () => checkout.has(at) && at !== to;

    const act = () => {
      if (mine === "write") checkout.write(at, adding(checkout, at, line));
      else if (mine === "remove" && checkout.has(at)) checkout.remove(at);
      else if (mine === "move" && movable()) checkout.move(at, to);
    };

    if (mine === "tool") await toolAdds(this.mine, at, line);
    else if (mine === "blind move")
      await this.mine.blindCommand(() => (movable() ? checkout.move(at, to) : undefined));
    else if (mine !== "nothing")
      await this.mine.command(async () => {
        if (inCommand) await others();
        act();
      });
  }

  async end() {
    for (const record of this.pending.splice(0)) {
      await record();
      this.known = true;
    }

    await this.away.end();
  }
}

/** Plays `run` in a shared checkout with a session from another repository at work, then closes it. */
const played = async (run: (play: Play) => Promise<void>) => {
  const checkout = await SharedCheckout.make({ "a.md": "base 1\nbase 2\n" });
  const repository = await SharedCheckout.make({ "a.md": "elsewhere\n" });

  try {
    const away = await (await checkout.session("Away", { cwd: repository.root })).start();
    const mine = await (await checkout.session("Prune the pears")).start();
    await run(new Play(checkout, mine, away));
  } finally {
    await checkout.close();
    await repository.close();
  }
};

propTest(
  "a Teammate reads no line the outside session wrote, once anything it did here is recorded",
  options,
  property(script, ({ steps, ended }, trial) =>
    played(async (play) => {
      for (const one of steps) await play.step(one);

      if (ended) await play.end();
      await play.mine.end();

      if (!play.known) return;
      const { text, answer } = await play.mine.diff("turn", true, TEAMMATE);

      trial.collect(ended ? "ended" : "open");

      if (steps.some(({ mine }) => mine.endsWith("move"))) trial.collect("moved");

      if (answer.fileIndex.length > 0) trial.collect("shown");
      expect(text).not.toContain("theirs");
    })
  )
    // Moved where the command's record shows it, where it can't, and with a new file in its place.
    .example([{ steps: [making("tool", "move")], ended: true }])
    .example([{ steps: [making("tool", "move", true)], ended: true }])
    .example([{ steps: [making("tool", "blind move")], ended: true }])
    .example([
      {
        steps: [
          making("tool", "move"),
          { theirs: null, mine: "write", path: "b.md", to: "b.md", during: false },
        ],
        ended: true,
      },
    ])
    // Gone, and its next write not recorded yet.
    .example([
      {
        steps: [
          making("tool", "remove"),
          {
            theirs: { path: "c.md", how: "late" },
            mine: "write",
            path: "a.md",
            to: "a.md",
            during: true,
          },
        ],
        ended: false,
      },
    ])
    .cover("ended", 20)
    .cover("open", 20)
    .cover("moved", 20)
    .cover("shown", 5)
);

propTest(
  "a session that wrote nothing here changes neither the owner's diff nor a Teammate's",
  options,
  property(script, ({ steps, ended }) =>
    played(async (play) => {
      for (const one of steps) {
        await play.away.blindCommand(() => {});
        await play.step({ ...one, theirs: null });
      }

      if (ended) await play.end();
      await play.mine.end();
      const everything = await play.mine.diff("turn", false);

      for (const share of [null, TEAMMATE]) {
        const { text, panel } = await play.mine.diff("turn", true, share);
        expect(text).toBe(everything.text);
        expect(panel.others).toBeNull();
      }
    })
  )
);
