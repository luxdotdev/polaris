import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { fixture, lost } from "./terminalClose.testing.ts";

const TERMINALS = ["t1", "t2", "t3"];

/** Who answers under the key: the terminals' Host, another one, or theirs over a dying link. */
type Link = "none" | "own" | "other" | "dying";

type Act =
  | { readonly op: "close"; readonly terminalId: string }
  | { readonly op: "connect"; readonly link: Exclude<Link, "none"> }
  | { readonly op: "disconnect" | "replace" | "readd" };

interface App {
  readonly machine: Awaited<ReturnType<typeof fixture>>;
  readonly asked: Array<string>;
  link: Link;
}

interface Snap {
  readonly link: Link;
  readonly asked: ReadonlyArray<string>;
  readonly closed: ReadonlyArray<string>;
}

const app = host<App, Act, null, Snap>({
  async open() {
    const machine = await fixture();

    for (const terminalId of TERMINALS) {
      await machine.connect({ terminalId });
      await machine.open();
    }

    return { machine, asked: [], link: "own" };
  },
  async act(state, act) {
    const { machine } = state;

    if (act.op === "close") {
      state.asked.push(act.terminalId);
      await machine.close(act.terminalId);
    } else if (act.op === "connect") {
      state.link = act.link;
      const hostId = act.link === "other" ? "b" : "a";

      await machine.connect(act.link === "dying" ? { hostId, close: lost } : { hostId });
    } else {
      state.link = "none";

      if (act.op === "disconnect") await machine.disconnect();

      if (act.op === "readd") await machine.remove();

      if (act.op !== "disconnect") await machine.replace();
    }

    await machine.quiet();

    return null;
  },
  observe: ({ link, asked, machine }) => ({
    link,
    asked: [...asked],
    closed: [...machine.closed],
  }),
  close: ({ machine }) => machine[Symbol.asyncDispose](),
});

export default test<Act, undefined, { app: typeof app }>({
  id: "terminal-close",
  maxSteps: 14,
  hosts: { app },
  choices(w): Choice<Act>[] {
    const { link, asked } = w.snapshots.app;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "replace" }, 2),
      choice<Act>({ op: "readd" }, 1),
      ...TERMINALS.flatMap((terminalId) =>
        asked.includes(terminalId) ? [] : [choice<Act>({ op: "close", terminalId }, 2)]
      ),
    ];

    return link === "none"
      ? [
          ...out,
          choice<Act>({ op: "connect", link: "own" }, 3),
          choice<Act>({ op: "connect", link: "other" }, 2),
          choice<Act>({ op: "connect", link: "dying" }, 2),
        ]
      : [...out, choice<Act>({ op: "disconnect" }, 3)];
  },
  act(w, act) {
    w.hosts.app.send(act);
  },
  check(w) {
    const { link, asked, closed } = w.snapshots.app;

    expect(
      closed.filter((answer) => !answer.startsWith("a:")),
      "never-on-another-host"
    ).toEqual([]);
    expect(new Set(closed).size, "answered-once").toEqual(closed.length);

    // The other half: whatever was replaced or lost on the way, its Host's return closes it.
    if (link === "own")
      expect([...closed].sort(), "closed-once-its-host-is-back").toEqual(
        asked.map((id) => `a:${id}`).sort()
      );
  },
});
